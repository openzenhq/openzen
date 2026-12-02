/**
 * One-time migrations that run on startup.
 *
 * Each migration is a stable id plus per-target content predicates. A successful run writes a
 * per-target marker under `<agentDir>/migrations/`; a failed or interrupted run writes none. Before
 * any predicate runs, recovery repairs work an interrupted run left behind. The whole ledger runs
 * under one lock scoped to the agent dir, so two processes cannot migrate the same target at once.
 */

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import chalk from "chalk";
import { CONFIG_DIR_NAME, getAgentDir, SITE_URL } from "./config.ts";
import { FileAuthStorageBackend } from "./core/auth-storage.ts";
import { migrateKeybindingsConfig } from "./core/keybindings.ts";
import { SessionLockError, withSessionLockSync } from "./core/session-lock.ts";
import { CURRENT_SETTINGS_VERSION } from "./core/settings-schema.ts";
import { workspaceFileMode, writeFileAtomicallySync } from "./utils/atomic-file.ts";
import { stripBom } from "./utils/text.ts";

const MIGRATION_GUIDE_URL = `${SITE_URL}/changelog#extensions-migration`;
const EXTENSIONS_DOC_URL = `${SITE_URL}/docs/extensions`;
const LEDGER_VERSION = 1;
const LEDGER_LOCK_MAX_WAIT_MS = 2_000;

/** Paths a migration set operates on. Targets are absolute paths. */
export interface MigrationContext {
	agentDir: string;
	cwd: string;
}

export interface MigrationOutcome {
	/** Providers whose credentials this migration copied into auth.json. */
	migratedAuthProviders?: string[];
	/** A backup taken inside `run`, for migrations that must back up under a lock. */
	backupPath?: string;
	/** Set when `run` re-checked under its lock and found no work; no marker is written. */
	skipped?: boolean;
}

/** One reviewed migration step. Ids are append-only and must never change meaning. */
export interface MigrationDefinition {
	id: string;
	/** Every target this migration may change. Called again under the ledger lock. */
	targets(context: MigrationContext): string[];
	/** Content gate for one target. It runs only after recovery and only when no marker exists. */
	shouldRun(target: string): boolean;
	/** Preserve the pre-migration state; returns the path recorded in the marker. */
	backup?(target: string): string | undefined;
	/** Perform the migration. Throwing writes no marker and leaves the target for a later retry. */
	run(target: string): MigrationOutcome | undefined;
	/** Idempotent repair of an interrupted run. Runs before every shouldRun predicate. */
	recover?(context: MigrationContext): void;
}

export interface RunMigrationsOptions {
	agentDir?: string;
	/** Replace the built-in registry. Tests use this to prove ledger semantics. */
	migrations?: readonly MigrationDefinition[];
	now?: () => Date;
}

export interface RunMigrationsResult {
	migratedAuthProviders: string[];
	deprecationWarnings: string[];
	applied: string[];
	warnings: string[];
}

interface MigrationMarker {
	version: typeof LEDGER_VERSION;
	id: string;
	target: string;
	backupPath: string | null;
	completedAt: string;
}

function markerPath(agentDir: string, id: string, target: string): string {
	const digest = createHash("sha256").update(`${id}\0${target}`).digest("hex").slice(0, 16);
	return join(agentDir, "migrations", `${id}-${digest}.json`);
}

function writeMarker(path: string, marker: MigrationMarker): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileAtomicallySync(path, `${JSON.stringify(marker, null, 2)}\n`, {
		mode: workspaceFileMode(),
		allowMoveAside: false,
	});
}

/** Backup a file beside itself. One `.bak` per target, refreshed for each new migration generation. */
function backupFile(target: string): string {
	const backup = `${target}.bak`;
	copyFileSync(target, backup);
	return backup;
}

/** Parse a JSON object without quoting user content in errors. */
function parseObjectText(content: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(stripBom(content));
		return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

function parseObjectFile(path: string): Record<string, unknown> | undefined {
	try {
		return parseObjectText(readFileSync(path, "utf-8"));
	} catch {
		return undefined;
	}
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A settings file with a newer schemaVersion belongs to a newer build and is read-only here. */
function isNewerSettingsFile(settings: Record<string, unknown>): boolean {
	const version = settings.schemaVersion;
	return typeof version === "number" && Number.isInteger(version) && version > CURRENT_SETTINGS_VERSION;
}

function mergeProvider(auth: Record<string, unknown>, provider: string, credential: Record<string, unknown>): boolean {
	if (auth[provider] !== undefined) return false;
	auth[provider] = credential;
	return true;
}

/**
 * Merge credentials into auth.json through the W2 AuthStorage backend: exclusive first creation,
 * the auth lock, and an atomic publish. A concurrent login cannot be overwritten by a rename.
 */
function mergeCredentialsIntoAuth(
	authPath: string,
	entries: ReadonlyArray<readonly [string, Record<string, unknown>]>,
): string[] {
	const backend = new FileAuthStorageBackend(authPath);
	return backend.withLock((current) => {
		const auth = current === undefined ? {} : parseObjectText(current);
		if (!auth) throw new Error("auth.json is not a JSON object; refusing to overwrite it");
		const providers: string[] = [];
		for (const [provider, credential] of entries) {
			if (mergeProvider(auth, provider, credential)) providers.push(provider);
		}
		return {
			result: providers,
			next: providers.length > 0 ? `${JSON.stringify(auth, null, 2)}\n` : undefined,
		};
	});
}

function oauthMigration(agentDir: string): MigrationDefinition {
	const oauthPath = join(agentDir, "oauth.json");
	const authPath = join(agentDir, "auth.json");
	return {
		id: "oauth-to-auth-json-v1",
		targets: () => [oauthPath],
		shouldRun: (target) => existsSync(target) && !existsSync(authPath),
		backup: backupFile,
		run(target) {
			const parsed = parseObjectFile(target);
			if (!parsed) throw new Error("oauth.json is not a JSON object");
			const entries: Array<readonly [string, Record<string, unknown>]> = Object.entries(parsed)
				.filter((entry): entry is [string, Record<string, unknown>] => isPlainObject(entry[1]))
				.map(([provider, credential]) => [provider, { type: "oauth", ...credential }] as const);
			const providers = entries.length > 0 ? mergeCredentialsIntoAuth(authPath, entries) : [];
			renameSync(target, `${target}.migrated`);
			return { migratedAuthProviders: providers };
		},
	};
}

function settingsApiKeysMigration(agentDir: string): MigrationDefinition {
	const settingsPath = join(agentDir, "settings.json");
	const authPath = join(agentDir, "auth.json");
	const backupPath = `${settingsPath}.bak-settings-api-keys-to-auth-json-v1`;
	return {
		id: "settings-api-keys-to-auth-json-v1",
		targets: () => [settingsPath],
		shouldRun(target) {
			const settings = parseObjectFile(target);
			return (
				settings !== undefined &&
				!isNewerSettingsFile(settings) &&
				isPlainObject(settings.apiKeys) &&
				Object.keys(settings.apiKeys).length > 0
			);
		},
		run(target) {
			let providers: string[] = [];
			let wrote = false;
			// The settings lock is the same per-file lock FileSettingsStorage uses. Re-read under it
			// so a concurrent save or a newer build's write is never overwritten.
			withSessionLockSync(target, () => {
				const content = existsSync(target) ? readFileSync(target, "utf-8") : undefined;
				if (content === undefined) return;
				const settings = parseObjectText(content);
				if (!settings) throw new Error("settings.json is not a JSON object");
				if (isNewerSettingsFile(settings)) return;
				const apiKeys = settings.apiKeys;
				if (!isPlainObject(apiKeys) || Object.keys(apiKeys).length === 0) return;

				const stringKeys = Object.entries(apiKeys).filter(
					(entry): entry is [string, string] => typeof entry[1] === "string",
				);
				if (stringKeys.length > 0) {
					providers = mergeCredentialsIntoAuth(
						authPath,
						stringKeys.map(([provider, key]) => [provider, { type: "api_key", key }] as const),
					);
				}

				// Back up under the settings lock, before the write. A migration-specific name keeps the
				// settings manager's own <file>.bak from overwriting the ledger's recorded backup.
				copyFileSync(target, backupPath);
				delete settings.apiKeys;
				writeFileAtomicallySync(target, `${JSON.stringify(settings, null, 2)}\n`, {
					mode: workspaceFileMode(),
					preserveExistingMode: true,
					allowMoveAside: false,
				});
				wrote = true;
			});
			return wrote ? { migratedAuthProviders: providers, backupPath } : { skipped: true };
		},
	};
}

interface SessionFileHeader {
	cwd: string;
}

function readSessionFileHeader(path: string): SessionFileHeader | undefined {
	try {
		const firstLine = readFileSync(path, "utf-8").split("\n")[0];
		if (!firstLine?.trim()) return undefined;
		const header: unknown = JSON.parse(firstLine);
		if (!isPlainObject(header) || header.type !== "session" || typeof header.cwd !== "string") return undefined;
		return { cwd: header.cwd };
	} catch {
		return undefined;
	}
}

function sessionMoveMigration(agentDir: string): MigrationDefinition {
	return {
		id: "sessions-from-agent-root-v1",
		targets: () => {
			try {
				return readdirSync(agentDir)
					.filter((name) => name.endsWith(".jsonl"))
					.map((name) => join(agentDir, name));
			} catch {
				return [];
			}
		},
		shouldRun: (target) => readSessionFileHeader(target) !== undefined,
		backup: backupFile,
		run(target) {
			const header = readSessionFileHeader(target);
			if (!header) return;
			const safePath = `--${header.cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
			const correctDir = join(agentDir, "sessions", safePath);
			mkdirSync(correctDir, { recursive: true });
			const newPath = join(correctDir, basename(target));
			if (existsSync(newPath)) return;
			renameSync(target, newPath);
		},
	};
}

const TOOL_BINARIES = new Set(["fd", "rg", "fd.exe", "rg.exe"]);

function toolsToBinMigration(agentDir: string): MigrationDefinition {
	const toolsDir = join(agentDir, "tools");
	const binDir = join(agentDir, "bin");
	return {
		id: "tools-to-bin-v1",
		targets: () => {
			try {
				return readdirSync(toolsDir)
					.filter((name) => TOOL_BINARIES.has(name))
					.map((name) => join(toolsDir, name));
			} catch {
				return [];
			}
		},
		shouldRun: (target) => existsSync(target),
		backup: backupFile,
		run(target) {
			mkdirSync(binDir, { recursive: true });
			const newPath = join(binDir, basename(target));
			if (existsSync(newPath)) {
				rmSync(target, { force: true });
				return;
			}
			renameSync(target, newPath);
			console.log(chalk.green("Migrated managed binaries tools/ → bin/"));
		},
	};
}

function commandsToPromptsMigration(cwd: string, agentDir: string): MigrationDefinition {
	const targetsFor = (): string[] => {
		return [join(agentDir, "commands"), join(cwd, CONFIG_DIR_NAME, "commands")].filter((path) => existsSync(path));
	};
	return {
		id: "commands-to-prompts-v1",
		targets: targetsFor,
		shouldRun: (target) => existsSync(target) && !existsSync(join(dirname(target), "prompts")),
		// The rename preserves every byte; the destination is the recoverable copy.
		backup: (target) => join(dirname(target), "prompts"),
		run(target) {
			const label = target.startsWith(agentDir) ? "Global" : "Project";
			renameSync(target, join(dirname(target), "prompts"));
			console.log(chalk.green(`Migrated ${label} commands/ → prompts/`));
		},
	};
}

function keybindingsMigration(agentDir: string): MigrationDefinition {
	const configPath = join(agentDir, "keybindings.json");
	return {
		id: "keybindings-config-v1",
		targets: () => [configPath],
		shouldRun(target) {
			const parsed = parseObjectFile(target);
			return parsed !== undefined && migrateKeybindingsConfig(parsed).migrated;
		},
		backup: backupFile,
		run(target) {
			const parsed = parseObjectFile(target);
			if (!parsed) throw new Error("keybindings.json is not a JSON object");
			const { config, migrated } = migrateKeybindingsConfig(parsed);
			if (!migrated) return;
			writeFileAtomicallySync(target, `${JSON.stringify(config, null, 2)}\n`, {
				mode: workspaceFileMode(),
				preserveExistingMode: true,
				allowMoveAside: false,
			});
		},
	};
}

function defaultMigrations(context: MigrationContext): MigrationDefinition[] {
	return [
		oauthMigration(context.agentDir),
		settingsApiKeysMigration(context.agentDir),
		sessionMoveMigration(context.agentDir),
		toolsToBinMigration(context.agentDir),
		commandsToPromptsMigration(context.cwd, context.agentDir),
		keybindingsMigration(context.agentDir),
	];
}

function authMigrations(agentDir: string): MigrationDefinition[] {
	return [oauthMigration(agentDir), settingsApiKeysMigration(agentDir)];
}

function safeTargets(migration: MigrationDefinition, context: MigrationContext): string[] {
	try {
		return migration.targets(context);
	} catch {
		return [];
	}
}

/**
 * Check for deprecated hooks/ and tools/ directories.
 * Note: tools/ may contain fd/rg binaries extracted by pi, so only warn if it has other files.
 */
function checkDeprecatedExtensionDirs(baseDir: string, label: string): string[] {
	const hooksDir = join(baseDir, "hooks");
	const toolsDir = join(baseDir, "tools");
	const warnings: string[] = [];

	if (existsSync(hooksDir)) {
		warnings.push(`${label} hooks/ directory found. Hooks have been renamed to extensions.`);
	}

	if (existsSync(toolsDir)) {
		// Check if tools/ contains anything other than fd/rg (which are auto-extracted binaries)
		try {
			const entries = readdirSync(toolsDir);
			const customTools = entries.filter((entry) => {
				const lower = entry.toLowerCase();
				return (
					lower !== "fd" && lower !== "rg" && lower !== "fd.exe" && lower !== "rg.exe" && !entry.startsWith(".") // Ignore .DS_Store and other hidden files
				);
			});
			if (customTools.length > 0) {
				warnings.push(
					`${label} tools/ directory contains custom tools. Custom tools have been merged into extensions.`,
				);
			}
		} catch {
			// Ignore read errors
		}
	}

	return warnings;
}

function collectDeprecationWarnings(context: MigrationContext): string[] {
	return [
		...checkDeprecatedExtensionDirs(context.agentDir, "Global"),
		...checkDeprecatedExtensionDirs(join(context.cwd, CONFIG_DIR_NAME), "Project"),
	];
}

/**
 * Print deprecation warnings and wait for keypress.
 */
export async function showDeprecationWarnings(warnings: string[]): Promise<void> {
	if (warnings.length === 0) return;

	for (const warning of warnings) {
		console.log(chalk.yellow(`Warning: ${warning}`));
	}
	console.log(chalk.yellow(`\nMove your extensions to the extensions/ directory.`));
	console.log(chalk.yellow(`Migration guide: ${MIGRATION_GUIDE_URL}`));
	console.log(chalk.yellow(`Documentation: ${EXTENSIONS_DOC_URL}`));
	console.log(chalk.dim(`\nPress any key to continue...`));

	await new Promise<void>((resolve) => {
		process.stdin.setRawMode?.(true);
		process.stdin.resume();
		process.stdin.once("data", () => {
			process.stdin.setRawMode?.(false);
			process.stdin.pause();
			resolve();
		});
	});
	console.log();
}

/**
 * Run the migration ledger once. A migration that does not apply leaves the target byte-identical
 * and creates no backup, marker or journal entry. A failed migration writes no marker; the next
 * startup retries it. A held agent-dir lock reports a warning and changes nothing.
 */
export function runMigrations(cwd: string, options: RunMigrationsOptions = {}): RunMigrationsResult {
	const agentDir = options.agentDir ?? getAgentDir();
	const context: MigrationContext = { agentDir, cwd };
	const migrations = options.migrations ?? defaultMigrations(context);
	const now = options.now ?? (() => new Date());
	const result: RunMigrationsResult = {
		migratedAuthProviders: [],
		deprecationWarnings: collectDeprecationWarnings(context),
		applied: [],
		warnings: [],
	};

	// A missing agent dir cannot hold any migration targets. Returning here also keeps a fresh
	// install from creating the config directory just to check for work.
	if (!existsSync(agentDir)) return result;
	const hasCandidate = migrations.some((migration) =>
		safeTargets(migration, context).some((target) => existsSync(target)),
	);
	if (!hasCandidate) return result;

	try {
		withSessionLockSync(
			join(agentDir, ".migrations"),
			() => {
				// Recovery runs before any predicate, so an interrupted run is repaired before the
				// ledger decides what still needs doing.
				for (const migration of migrations) {
					if (!migration.recover) continue;
					try {
						migration.recover(context);
					} catch (error) {
						result.warnings.push(
							`Migration ${migration.id} recovery failed: ${
								error instanceof Error ? error.message : String(error)
							}`,
						);
					}
				}

				for (const migration of migrations) {
					for (const target of safeTargets(migration, context)) {
						if (!existsSync(target)) continue;
						const marker = markerPath(agentDir, migration.id, target);
						if (existsSync(marker)) continue;
						let applies: boolean;
						try {
							applies = migration.shouldRun(target);
						} catch (error) {
							result.warnings.push(
								`Migration ${migration.id} predicate failed for ${target}: ${
									error instanceof Error ? error.message : String(error)
								}`,
							);
							continue;
						}
						if (!applies) continue;

						let preRunBackup: string | null = null;
						try {
							preRunBackup = migration.backup?.(target) ?? null;
							const outcome = migration.run(target) ?? {};
							if (outcome.skipped) continue;
							const backupPath = outcome.backupPath ?? preRunBackup;
							writeMarker(marker, {
								version: LEDGER_VERSION,
								id: migration.id,
								target,
								backupPath,
								completedAt: now().toISOString(),
							});
							result.applied.push(`${migration.id}:${target}`);
							if (outcome.migratedAuthProviders) {
								result.migratedAuthProviders.push(...outcome.migratedAuthProviders);
							}
						} catch (error) {
							result.warnings.push(
								`Migration ${migration.id} failed for ${target}: ${
									error instanceof Error ? error.message : String(error)
								}`,
							);
						}
					}
				}
			},
			{ maxWaitMs: LEDGER_LOCK_MAX_WAIT_MS },
		);
	} catch (error) {
		if (!(error instanceof SessionLockError)) throw error;
		result.warnings.push(`Could not acquire the migration ledger lock for ${agentDir}: ${error.message}`);
	}

	return result;
}

/**
 * Migrate legacy oauth.json and settings.json apiKeys to auth.json.
 *
 * @returns Array of provider names that were migrated
 */
export function migrateAuthToAuthJson(): string[] {
	const agentDir = getAgentDir();
	return runMigrations(process.cwd(), { agentDir, migrations: authMigrations(agentDir) }).migratedAuthProviders;
}

/**
 * Migrate sessions from ~/.openzen/agent/*.jsonl to proper session directories.
 *
 * Bug in v0.30.0: Sessions were saved to ~/.openzen/agent/ instead of
 * ~/.openzen/agent/sessions/<encoded-cwd>/. This migration moves them
 * to the correct location based on the cwd in their session header.
 */
export function migrateSessionsFromAgentRoot(): void {
	const agentDir = getAgentDir();
	runMigrations(process.cwd(), { agentDir, migrations: [sessionMoveMigration(agentDir)] });
}
