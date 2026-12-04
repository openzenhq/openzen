import type { ThinkingLevel } from "@openzenhq/pi-agent-core";
import type { Model } from "@openzenhq/pi-ai";
import type { ScrollViewScrollbar, TerminalCapabilities, WheelScrollLines } from "@openzenhq/pi-tui";
import { createHash, randomUUID } from "crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from "fs";
import { dirname, join } from "path";
import type { Static, TObject } from "typebox";
import { Value } from "typebox/value";
import { isDeepStrictEqual } from "util";
import { CONFIG_DIR_NAME, getAgentDir } from "../config.ts";
import { workspaceFileMode, writeFileAtomicallySync } from "../utils/atomic-file.ts";
import { normalizePath, resolvePath } from "../utils/paths.ts";
import { APPROVAL_MODES, type ApprovalMode, type ApprovalModeState, isApprovalMode } from "./approval-mode.ts";
import {
	formatSettingsIssue,
	type ParsedSettingsFile,
	parseSettingsFile,
	serializeSettingsFile,
	validateSettingsValues,
} from "./config-validation.ts";
import {
	assertFeatureSettingsDefinition,
	type FeatureSettingsDefinition,
	type FeatureSettingsWriteResult,
	hasNewerFeatureSettings,
	migrateFeatureSettings,
	newerFeatureSettingsNamespaces,
	getFeatureSettings as readFeatureSettings,
} from "./feature-settings.ts";
import { DEFAULT_HTTP_IDLE_TIMEOUT_MS, parseHttpIdleTimeoutMs } from "./http-dispatcher.ts";
import { withSessionLockSync } from "./session-lock.ts";
import { SETTINGS_DEFAULTS } from "./settings-defaults.ts";
import {
	type ApprovalRule,
	type CacheWarmingMode,
	type CompactionModelOverride,
	CURRENT_SETTINGS_VERSION,
	type DefaultProjectTrust,
	type FullscreenExitOutput,
	type MermaidRenderingMode,
	type NoticeSettings,
	type PackageSource,
	type QuietStartup,
	type SessionShareDestination,
	type Settings,
	type ThinkingBudgetsSettings,
	type TransportSetting,
	type TuiMode,
	type WarningSettings,
} from "./settings-schema.ts";

export type {
	ApprovalMode,
	ApprovalRule,
	BranchSummarySettings,
	CacheWarmingMode,
	CodemodeMode,
	CodemodeSettings,
	CompactionModelOverride,
	CompactionSettings,
	DefaultProjectTrust,
	FullscreenExitOutput,
	ImageSettings,
	MarkdownSettings,
	MermaidRenderingMode,
	NoticeSettings,
	PackageSource,
	ProviderRetrySettings,
	QuietStartup,
	RetrySettings,
	SessionShareDestination,
	Settings,
	TerminalSettings,
	ThinkingBudgetsSettings,
	TransportSetting,
	TuiMode,
	WarningSettings,
} from "./settings-schema.ts";
/** Cache-warming profile. "idle" also warms between agent runs. */
export const CACHE_WARMING_MODES = ["off", "streaming", "idle"] as const satisfies readonly CacheWarmingMode[];

const DEFAULT_COMPACTION_TOKEN_SETTINGS: Required<CompactionModelOverride> = {
	reserveTokens: SETTINGS_DEFAULTS.compaction.reserveTokens,
	keepRecentTokens: SETTINGS_DEFAULTS.compaction.keepRecentTokens,
};

function isMergeableObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Settings files are not schema-validated at load time; keep only valid approval rule values. */
function sanitizeApprovalRules(value: unknown): Record<string, ApprovalRule> {
	if (!isMergeableObject(value)) return {};
	const rules: Record<string, ApprovalRule> = {};
	for (const [key, rule] of Object.entries(value)) {
		if (rule === "allow" || rule === "prompt" || rule === "deny") rules[key] = rule;
	}
	return rules;
}

function deepMergeObjects(base: Record<string, unknown>, overrides: Record<string, unknown>): Record<string, unknown> {
	const result = { ...base };

	for (const key of Object.keys(overrides)) {
		const overrideValue = overrides[key];
		if (overrideValue === undefined) {
			continue;
		}

		const baseValue = base[key];
		result[key] =
			isMergeableObject(baseValue) && isMergeableObject(overrideValue)
				? deepMergeObjects(baseValue, overrideValue)
				: overrideValue;
	}

	return result;
}

/** Tools enabled at startup when `defaultTools` does not change them. */
export const DEFAULT_TOOL_NAMES: readonly string[] = ["read", "bash", "edit", "write"];

/** Whether a tool selection entry is a `+name` or `-name` modifier. */
export function isToolModifier(entry: unknown): boolean {
	return typeof entry === "string" && (entry.startsWith("+") || entry.startsWith("-"));
}

/**
 * Validate a tool list from `--tools` or the SDK `tools` option. It is either an allowlist of plain
 * names and patterns or a list of only `+name`/`-name` entries with exact names. Returns the
 * problem, or undefined when the list is valid.
 */
export function getToolListError(entries: readonly string[]): string | undefined {
	const modifiers = entries.filter(isToolModifier);
	if (modifiers.length === 0) return undefined;
	if (modifiers.length < entries.length) return "tool names cannot be mixed with +name or -name entries";
	const pattern = modifiers.find((entry) => entry.includes("*"));
	if (pattern) return `+name and -name entries take exact tool names, not patterns: ${pattern}`;
	return undefined;
}

/**
 * Apply the `+name` and `-name` entries of `entries` to `base` in order: `+name` adds a tool and
 * `-name` removes one. Other entries are ignored.
 */
export function applyToolModifiers(base: readonly string[], entries: readonly string[]): string[] {
	const tools = [...base];
	for (const entry of entries) {
		if (!isToolModifier(entry)) continue;
		const name = entry.slice(1);
		const index = tools.indexOf(name);
		if (entry.startsWith("+") && index === -1 && name) tools.push(name);
		else if (entry.startsWith("-") && index !== -1) tools.splice(index, 1);
	}
	return tools;
}

/**
 * Merge `defaultTools` of two settings layers. A list with plain tool names replaces the inherited
 * one; a list of only `+name`/`-name` entries is appended, so it modifies the inherited selection.
 */
function mergeDefaultTools(base: string[] | undefined, overrides: string[] | undefined): string[] | undefined {
	if (overrides === undefined) return base;
	// Settings files are not validated; a malformed value replaces instead of throwing here.
	if (!Array.isArray(base) || !Array.isArray(overrides) || !overrides.every(isToolModifier)) return overrides;
	return [...base, ...overrides];
}

/**
 * Resolve a merged `defaultTools` list: plain names replace `DEFAULT_TOOL_NAMES`, then `+name` adds
 * and `-name` removes a tool, in list order.
 */
function resolveDefaultTools(entries: string[]): string[] {
	const plain = entries.filter((entry) => !isToolModifier(entry));
	return applyToolModifiers(plain.length > 0 || entries.length === 0 ? plain : DEFAULT_TOOL_NAMES, entries);
}

/** Deep merge settings: project/overrides take precedence, nested objects merge recursively */
function deepMergeSettings(base: Settings, overrides: Settings): Settings {
	const merged = deepMergeObjects(base as Record<string, unknown>, overrides as Record<string, unknown>) as Settings;
	const defaultTools = mergeDefaultTools(base.defaultTools, overrides.defaultTools);
	return defaultTools === undefined ? merged : { ...merged, defaultTools };
}

function parseTimeoutSetting(value: unknown, settingName: string): number | undefined {
	const timeoutMs = parseHttpIdleTimeoutMs(value);
	if (timeoutMs !== undefined) {
		return timeoutMs;
	}
	if (value !== undefined) {
		throw new Error(`Invalid ${settingName} setting: ${String(value)}`);
	}
	return undefined;
}

export type SettingsScope = "global" | "project";

export interface SettingsManagerCreateOptions {
	projectTrusted?: boolean;
}

export interface SettingsStorage {
	/**
	 * Run `fn` against the current file content. `write: true` makes the read, merge, and write one
	 * locked critical section, so two processes creating a missing file cannot lose an update. The
	 * default is read-only: a missing file neither creates its directory nor takes a lock.
	 */
	withLock(
		scope: SettingsScope,
		fn: (current: string | undefined) => string | undefined,
		options?: { write?: boolean },
	): void;
	/** The file backing a scope, when the storage is file-backed. Used to quarantine a bad file. */
	pathFor?(scope: SettingsScope): string | undefined;
}

export interface SettingsError {
	scope: SettingsScope;
	path?: string;
	error: Error;
	/** Set when the error is a write conflict, so callers do not parse the message text. */
	conflict?: { field: string; nestedKey?: string };
}

/** A non-fatal settings condition: unknown keys, pruned leaves, read-only newer files, failed migration. */
export interface SettingsWarning {
	scope: SettingsScope;
	path?: string;
	message: string;
}

/** Whether the global settings layer can currently persist a change. */
export interface ApprovalModeWriteStatus {
	writable: boolean;
	reason?: string;
}

/** Result of a mode change after the settings write queue has settled. */
export type ApprovalModeSaveResult =
	| { kind: "saved"; state: ApprovalModeState }
	| {
			kind: "unsaved";
			state: ApprovalModeState;
			diskMode?: ApprovalMode;
			error: Error;
	  };

type SettingsPaths = Partial<Record<SettingsScope, string>>;

function toSettingsError(
	scope: SettingsScope,
	error: unknown,
	path?: string,
	conflict?: SettingsError["conflict"],
): SettingsError {
	return {
		scope,
		...(path ? { path } : {}),
		error: error instanceof Error ? error : new Error(String(error)),
		...(conflict ? { conflict } : {}),
	};
}

/**
 * A per-path generation captured when a settings file is loaded. The content hash is the
 * authoritative change signal: it is computed from the exact bytes this process parsed, so it
 * cannot be fooled by an `atime`/`mtime` touch. OMP's tuple also carries `(mtimeMs, size)` as a
 * cheap pre-check; settings files are small, so the hash alone is sufficient.
 */
interface FileGeneration {
	hash: string;
}

function computeGeneration(content: string | undefined): FileGeneration | undefined {
	if (content === undefined) return undefined;
	return { hash: createHash("sha256").update(content).digest("hex") };
}

interface SettingsLoadResult {
	settings: Settings;
	content: string | undefined;
	/** True when the file is newer than this build and must not be written. */
	readOnly: boolean;
	warnings: string[];
}

function formatSettingsIssues(issues: ReturnType<typeof parseSettingsFile>["issues"], filePath: string): string[] {
	return issues.map((issue) => formatSettingsIssue(issue, filePath));
}

/**
 * A parse failure for one settings file. `quarantined` is true only when the unparseable file was
 * moved aside successfully, so the caller may let a later save create a fresh file. A failed move
 * keeps the load-error gate, because overwriting the only copy would destroy it.
 */
class SettingsParseError extends Error {
	readonly quarantined: boolean;

	constructor(message: string, quarantined: boolean, cause: unknown) {
		super(message, { cause });
		this.quarantined = quarantined;
	}
}

/**
 * Move an unparseable settings file to a `<file>.broken-<timestamp>-<pid>-<uuid>` sibling so the
 * next load starts from defaults. The original bytes are never truncated in place. Returns the
 * backup path, or undefined when the file is already gone or the rename fails (best-effort; the
 * parse error still surfaces and names the original path).
 */
function quarantineInvalidFile(path: string): string | undefined {
	const backup = `${path}.broken-${Date.now()}-${process.pid}-${randomUUID()}`;
	try {
		renameSync(path, backup);
		return backup;
	} catch {
		return undefined;
	}
}

export class FileSettingsStorage implements SettingsStorage {
	private globalSettingsPath: string;
	private projectSettingsPath: string;

	constructor(cwd: string, agentDir: string) {
		const resolvedCwd = resolvePath(cwd);
		const resolvedAgentDir = resolvePath(agentDir);
		this.globalSettingsPath = join(resolvedAgentDir, "settings.json");
		this.projectSettingsPath = join(resolvedCwd, CONFIG_DIR_NAME, "settings.json");
	}

	pathFor(scope: SettingsScope): string {
		return scope === "global" ? this.globalSettingsPath : this.projectSettingsPath;
	}

	withLock(
		scope: SettingsScope,
		fn: (current: string | undefined) => string | undefined,
		options: { write?: boolean } = {},
	): void {
		const path = scope === "global" ? this.globalSettingsPath : this.projectSettingsPath;

		if (!options.write) {
			// Read-only: lock and read an existing file, but a missing file creates nothing.
			if (!existsSync(path)) {
				fn(undefined);
				return;
			}
			withSessionLockSync(path, () => {
				fn(readFileSync(path, "utf-8"));
			});
			return;
		}

		// One critical section covers the first-write race: two processes seeing no file each enter
		// this lock, and the second reads the first's write before merging its own fields.
		const dir = dirname(path);
		if (!existsSync(dir)) {
			mkdirSync(dir, { recursive: true });
		}
		withSessionLockSync(path, () => {
			const current = existsSync(path) ? readFileSync(path, "utf-8") : undefined;
			const next = fn(current);
			if (next !== undefined) {
				writeFileAtomicallySync(path, next, {
					mode: workspaceFileMode(),
					preserveExistingMode: true,
					// Keep the published path: a crashed move-aside would leave only an undiscoverable .bak.
					allowMoveAside: false,
				});
			}
		});
	}
}

export class InMemorySettingsStorage implements SettingsStorage {
	private global: string | undefined;
	private project: string | undefined;

	withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
		const current = scope === "global" ? this.global : this.project;
		const next = fn(current);
		if (next !== undefined) {
			if (scope === "global") {
				this.global = next;
			} else {
				this.project = next;
			}
		}
	}
}

export class SettingsManager {
	private storage: SettingsStorage;
	private globalSettings: Settings;
	private projectSettings: Settings;
	private settings: Settings;
	private projectTrusted: boolean;
	private modifiedFields = new Set<keyof Settings>(); // Track global fields modified during session
	private modifiedNestedFields = new Map<keyof Settings, Set<string>>(); // Track global nested field modifications
	private modifiedProjectFields = new Set<keyof Settings>(); // Track project fields modified during session
	private modifiedProjectNestedFields = new Map<keyof Settings, Set<string>>(); // Track project nested field modifications
	private globalSettingsLoadError: Error | null = null; // Track if global settings file had parse errors
	private projectSettingsLoadError: Error | null = null; // Track if project settings file had parse errors
	/** Parse failures per layer, even when the invalid file was quarantined successfully. */
	private globalSettingsLoadFailed = false;
	private projectSettingsLoadFailed = false;
	private writeQueue: Promise<void> = Promise.resolve();
	/** Serializes feature-settings writes so overlapping calls do not share modified marks/errors. */
	private featureWriteQueue: Promise<void> = Promise.resolve();
	private errors: SettingsError[];
	private warnings: SettingsWarning[] = [];
	private errorHandler: ((error: SettingsError) => void) | undefined;
	/** A file with a newer schemaVersion is read but never written by this build. */
	private globalSettingsReadOnly = false;
	private projectSettingsReadOnly = false;
	private settingsPaths: SettingsPaths;
	// Snapshots of each layer as loaded, before in-memory mutation, for per-field conflict detection.
	private loadedGlobalSettings: Settings;
	private loadedProjectSettings: Settings;
	private globalGeneration: FileGeneration | undefined;
	private projectGeneration: FileGeneration | undefined;
	/** CLI approval mode from `--approval-mode`. Never persisted or cleared by reload. */
	private cliApprovalModeOverride: ApprovalMode | undefined;
	/** Process-only mode that could not be saved, or a programmatic SDK/test override. */
	private sessionApprovalModeOverride: ApprovalMode | undefined;

	private constructor(
		storage: SettingsStorage,
		initialGlobal: Settings,
		initialProject: Settings,
		globalLoadError: Error | null = null,
		projectLoadError: Error | null = null,
		initialErrors: SettingsError[] = [],
		projectTrusted = true,
		settingsPaths: SettingsPaths = {},
	) {
		this.storage = storage;
		this.globalSettings = initialGlobal;
		this.projectSettings = initialProject;
		this.projectTrusted = projectTrusted;
		this.globalSettingsLoadError = globalLoadError;
		this.projectSettingsLoadError = projectLoadError;
		for (const error of initialErrors) {
			if (error.scope === "global") this.globalSettingsLoadFailed = true;
			else this.projectSettingsLoadFailed = true;
		}
		this.errors = [...initialErrors];
		this.settingsPaths = settingsPaths;
		this.loadedGlobalSettings = structuredClone(initialGlobal);
		this.loadedProjectSettings = structuredClone(initialProject);
		this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
	}

	/** Create a SettingsManager that loads from files */
	static create(
		cwd: string,
		agentDir: string = getAgentDir(),
		options: SettingsManagerCreateOptions = {},
	): SettingsManager {
		const resolvedCwd = resolvePath(cwd);
		const resolvedAgentDir = resolvePath(agentDir);
		const storage = new FileSettingsStorage(resolvedCwd, resolvedAgentDir);
		return SettingsManager.fromStorageWithPaths(storage, options, {
			global: join(resolvedAgentDir, "settings.json"),
			project: join(resolvedCwd, CONFIG_DIR_NAME, "settings.json"),
		});
	}

	/** Create a SettingsManager from an arbitrary storage backend */
	static fromStorage(storage: SettingsStorage, options: SettingsManagerCreateOptions = {}): SettingsManager {
		return SettingsManager.fromStorageWithPaths(storage, options);
	}

	/** Create a manager while retaining optional file paths for reported storage errors. */
	private static fromStorageWithPaths(
		storage: SettingsStorage,
		options: SettingsManagerCreateOptions,
		settingsPaths: SettingsPaths = {},
	): SettingsManager {
		const projectTrusted = options.projectTrusted ?? true;
		const globalLoad = SettingsManager.tryLoadFromStorage(storage, "global", true, settingsPaths.global);
		const projectLoad = SettingsManager.tryLoadFromStorage(storage, "project", projectTrusted, settingsPaths.project);
		const initialErrors: SettingsError[] = [];
		if (globalLoad.error) {
			initialErrors.push(toSettingsError("global", globalLoad.error, settingsPaths.global));
		}
		if (projectLoad.error) {
			initialErrors.push(toSettingsError("project", projectLoad.error, settingsPaths.project));
		}

		const manager = new SettingsManager(
			storage,
			globalLoad.settings,
			projectLoad.settings,
			globalLoad.quarantined ? null : globalLoad.error,
			projectLoad.quarantined ? null : projectLoad.error,
			initialErrors,
			projectTrusted,
			settingsPaths,
		);
		manager.globalGeneration = computeGeneration(globalLoad.content);
		manager.projectGeneration = computeGeneration(projectLoad.content);
		manager.globalSettingsReadOnly = globalLoad.readOnly;
		manager.projectSettingsReadOnly = projectLoad.readOnly;
		for (const message of globalLoad.warnings) manager.recordWarning("global", message);
		for (const message of projectLoad.warnings) manager.recordWarning("project", message);
		return manager;
	}

	/** Create an in-memory SettingsManager (no file I/O) */
	static inMemory(settings: Partial<Settings> = {}, options: SettingsManagerCreateOptions = {}): SettingsManager {
		const storage = new InMemorySettingsStorage();
		const initialSettings = SettingsManager.migrateSettings(
			structuredClone(settings) as Record<string, unknown>,
			CURRENT_SETTINGS_VERSION,
		).settings;
		storage.withLock("global", () =>
			serializeSettingsFile(initialSettings as Record<string, unknown>, CURRENT_SETTINGS_VERSION),
		);
		return SettingsManager.fromStorage(storage, options);
	}

	private static loadFromStorage(
		storage: SettingsStorage,
		scope: SettingsScope,
		projectTrusted = true,
		path?: string,
	): SettingsLoadResult {
		if (scope === "project" && !projectTrusted) {
			return { settings: {}, content: undefined, readOnly: false, warnings: [] };
		}

		let content: string | undefined;
		storage.withLock(scope, (current) => {
			content = current;
			return undefined;
		});

		if (!content) {
			return { settings: {}, content: undefined, readOnly: false, warnings: [] };
		}
		try {
			const parsedFile = parseSettingsFile(content);
			const version = parsedFile.schemaVersion;
			const filePath = path ?? storage.pathFor?.(scope);
			const displayPath = filePath ?? scope;
			const parsedWarnings = formatSettingsIssues(parsedFile.issues, displayPath);

			// A newer file is owned by a newer build. Read its values, but never migrate, prune or
			// overwrite it; unknown keys from that format must survive round trips through this process.
			if (version !== undefined && version > CURRENT_SETTINGS_VERSION) {
				return {
					settings: parsedFile.settings as Settings,
					content,
					readOnly: true,
					warnings: [
						...parsedWarnings,
						`Settings file ${displayPath} has schemaVersion ${version}, newer than ${CURRENT_SETTINGS_VERSION}; leaving it read-only.`,
					],
				};
			}

			const { settings: migratedSettings, migrated } = SettingsManager.migrateSettings(
				parsedFile.settings,
				version ?? 1,
			);
			// A feature namespace written by a newer build owns data this build cannot migrate.
			// Read it as-is (without validation pruning) and leave the scope read-only, matching the
			// envelope rule for a newer file.
			const newerFeatures = newerFeatureSettingsNamespaces(migratedSettings);
			if (newerFeatures.length > 0) {
				return {
					settings: parsedFile.settings as Settings,
					content,
					readOnly: true,
					warnings: [
						...parsedWarnings,
						`Settings file ${displayPath} contains feature settings written by a newer build (${newerFeatures.join(", ")}); leaving it read-only.`,
					],
				};
			}
			const validation = validateSettingsValues(migratedSettings as Record<string, unknown>);
			const warnings = [...parsedWarnings, ...formatSettingsIssues(validation.issues, displayPath)];
			let finalContent = content;
			let readOnly = false;
			let settings = validation.settings as Settings;
			if (version !== CURRENT_SETTINGS_VERSION || migrated) {
				const migration = SettingsManager.writeMigratedSettings(storage, scope, filePath, content);
				for (const message of migration.warnings) {
					if (!warnings.includes(message)) warnings.push(message);
				}
				if (migration.content !== undefined) finalContent = migration.content;
				readOnly = migration.readOnly;
				// The lock re-read may have seen a different file than the initial read. Its parsed
				// settings are authoritative, so memory and the generation baseline describe the same bytes.
				settings = migration.settings ?? settings;
			}
			return { settings, content: finalContent, readOnly, warnings };
		} catch (error) {
			const filePath = path ?? storage.pathFor?.(scope);
			if (filePath) {
				const backup = SettingsManager.quarantineIfUnchanged(storage, scope, filePath, content);
				const detail = error instanceof Error ? error.message : String(error);
				const message = `Failed to parse ${filePath}: ${detail}${backup ? ` (moved to ${backup})` : ""}`;
				throw new SettingsParseError(message, backup !== undefined, error);
			}
			throw error;
		}
	}

	/**
	 * Rewrite one legacy settings file in place after taking its `.bak`. The lock re-reads the file, so
	 * a concurrent migration wins without being overwritten. A failed backup or write leaves the file
	 * unchanged, writes no marker and is reported as a warning; the next load or save retries.
	 */
	private static writeMigratedSettings(
		storage: SettingsStorage,
		scope: SettingsScope,
		path: string | undefined,
		loadedContent: string,
	): { content?: string; readOnly: boolean; settings?: Settings; warnings: string[] } {
		let written: string | undefined;
		let latest: string | undefined;
		let latestSettings: Settings | undefined;
		let readOnly = false;
		const warnings: string[] = [];
		try {
			storage.withLock(
				scope,
				(current) => {
					latest = current;
					if (current === undefined) return undefined;
					const parsedFile = parseSettingsFile(current);
					const displayPath = path ?? scope;
					if (parsedFile.schemaVersion !== undefined && parsedFile.schemaVersion > CURRENT_SETTINGS_VERSION) {
						readOnly = true;
						latestSettings = parsedFile.settings as Settings;
						warnings.push(
							`Settings file ${displayPath} has schemaVersion ${parsedFile.schemaVersion}, newer than ${CURRENT_SETTINGS_VERSION}; leaving it read-only.`,
						);
						return undefined;
					}
					const { settings: migratedSettings, migrated } = SettingsManager.migrateSettings(
						parsedFile.settings,
						parsedFile.schemaVersion ?? 1,
					);
					const validation = validateSettingsValues(migratedSettings as Record<string, unknown>);
					latestSettings = validation.settings as Settings;
					warnings.push(...formatSettingsIssues([...parsedFile.issues, ...validation.issues], displayPath));
					if (parsedFile.schemaVersion === CURRENT_SETTINGS_VERSION && !migrated) return undefined;

					const targetPath = storage.pathFor?.(scope) ?? path;
					if (targetPath) {
						try {
							copyFileSync(targetPath, `${targetPath}.bak`);
						} catch (error) {
							throw new Error(
								`Failed to back up ${targetPath} before migration: ${
									error instanceof Error ? error.message : String(error)
								}`,
							);
						}
					}
					written = serializeSettingsFile(validation.settings, CURRENT_SETTINGS_VERSION);
					return written;
				},
				{ write: true },
			);
		} catch (error) {
			const message = `Failed to migrate ${path ?? scope}: ${
				error instanceof Error ? error.message : String(error)
			}`;
			if (!warnings.includes(message)) warnings.push(message);
			return {
				content: latest ?? loadedContent,
				readOnly,
				settings: latestSettings,
				warnings,
			};
		}
		return { content: written ?? latest ?? loadedContent, readOnly, settings: latestSettings, warnings };
	}

	/**
	 * Move an unparseable file aside only when it still holds exactly the bytes that failed to parse.
	 * The re-read happens under the settings lock, so a concurrent writer that replaced the invalid
	 * file with valid content keeps its file: renaming it would discard a valid write. A missing file
	 * or an unavailable lock also leaves the file alone and reports the parse error unquarantined.
	 */
	private static quarantineIfUnchanged(
		storage: SettingsStorage,
		scope: SettingsScope,
		path: string,
		invalidContent: string,
	): string | undefined {
		try {
			let backup: string | undefined;
			storage.withLock(scope, (current) => {
				if (current !== invalidContent) return undefined;
				backup = quarantineInvalidFile(path);
				return undefined;
			});
			return backup;
		} catch {
			return undefined;
		}
	}

	private static tryLoadFromStorage(
		storage: SettingsStorage,
		scope: SettingsScope,
		projectTrusted = true,
		path?: string,
	): SettingsLoadResult & { error: Error | null; quarantined: boolean } {
		try {
			const loaded = SettingsManager.loadFromStorage(storage, scope, projectTrusted, path);
			return { ...loaded, error: null, quarantined: false };
		} catch (error) {
			return {
				settings: {},
				content: undefined,
				readOnly: false,
				warnings: [],
				error: error as Error,
				quarantined: error instanceof SettingsParseError && error.quarantined,
			};
		}
	}

	/** Migrate old settings format to new format. Returns whether any migration was applied. */
	private static migrateSettings(
		settings: Record<string, unknown>,
		fromVersion: number,
	): { settings: Settings; migrated: boolean } {
		let migrated = false;

		// Migrate queueMode -> steeringMode
		if ("queueMode" in settings && !("steeringMode" in settings)) {
			settings.steeringMode = settings.queueMode;
			delete settings.queueMode;
			migrated = true;
		}

		// Migrate legacy websockets boolean -> transport enum
		if (!("transport" in settings) && typeof settings.websockets === "boolean") {
			settings.transport = settings.websockets ? "websocket" : "sse";
			delete settings.websockets;
			migrated = true;
		}

		// Migrate showCacheMissNotices -> notices.*; keys already set in notices win
		if (typeof settings.showCacheMissNotices === "boolean") {
			const shown = settings.showCacheMissNotices;
			const notices = typeof settings.notices === "object" && settings.notices !== null ? settings.notices : {};
			settings.notices = {
				cacheMisses: shown,
				cacheWarming: shown,
				compactionCosts: shown,
				reasoningDrops: shown,
				...notices,
			};
			migrated = true;
		}
		delete settings.showCacheMissNotices;

		// Migrate old skills object format to new array format
		if (
			"skills" in settings &&
			typeof settings.skills === "object" &&
			settings.skills !== null &&
			!Array.isArray(settings.skills)
		) {
			const skillsSettings = settings.skills as {
				enableSkillCommands?: boolean;
				customDirectories?: unknown;
			};
			if (skillsSettings.enableSkillCommands !== undefined && settings.enableSkillCommands === undefined) {
				settings.enableSkillCommands = skillsSettings.enableSkillCommands;
			}
			if (Array.isArray(skillsSettings.customDirectories) && skillsSettings.customDirectories.length > 0) {
				settings.skills = skillsSettings.customDirectories;
			} else {
				delete settings.skills;
			}
			migrated = true;
		}

		// Migrate retry.maxDelayMs -> retry.provider.maxRetryDelayMs
		if (
			"retry" in settings &&
			typeof settings.retry === "object" &&
			settings.retry !== null &&
			!Array.isArray(settings.retry)
		) {
			const retrySettings = settings.retry as Record<string, unknown>;
			const providerSettings =
				typeof retrySettings.provider === "object" && retrySettings.provider !== null
					? (retrySettings.provider as Record<string, unknown>)
					: undefined;
			if (
				typeof retrySettings.maxDelayMs === "number" &&
				(providerSettings?.maxRetryDelayMs === undefined || providerSettings?.maxRetryDelayMs === null)
			) {
				retrySettings.provider = {
					...(providerSettings ?? {}),
					maxRetryDelayMs: retrySettings.maxDelayMs,
				};
				migrated = true;
			}
			delete retrySettings.maxDelayMs;
		}

		// v3 introduced per-feature settings versions. A file from before v3 has no version map,
		// so every stored feature namespace starts at version 1 before its migrations run.
		if (fromVersion < 3 && isMergeableObject(settings.features)) {
			const versions = isMergeableObject(settings.featureSettingsVersions) ? settings.featureSettingsVersions : {};
			for (const namespace of Object.keys(settings.features)) {
				if (versions[namespace] === undefined) versions[namespace] = 1;
			}
			if (Object.keys(versions).length > 0) settings.featureSettingsVersions = versions;
			migrated = true;
		}
		if (migrateFeatureSettings(settings)) migrated = true;

		return { settings: settings as Settings, migrated };
	}

	/** A copy of the effective settings: global and project settings merged, with overrides. */
	getSettings(): Settings {
		return structuredClone(this.settings);
	}

	/** Effective value of one feature's settings, merged over its defaults. */
	getFeatureSettings<TSchema extends TObject>(definition: FeatureSettingsDefinition<TSchema>): Static<TSchema> {
		return readFeatureSettings(this.settings, definition);
	}

	/**
	 * Validate and persist one feature's settings. Global is the default; a project write requires
	 * project trust. Concurrent writes to the same namespace return `conflict` and keep the on-disk
	 * value.
	 */
	setFeatureSettings<TSchema extends TObject>(
		definition: FeatureSettingsDefinition<TSchema>,
		value: Static<TSchema>,
		options?: { scope?: "global" | "project" },
	): Promise<FeatureSettingsWriteResult> {
		// A SettingsManager owns shared modified-field sets and an error list. Two overlapping
		// feature writes would snapshot each other's nested keys and consume each other's errors,
		// so start each call only after the previous one has settled and cleared its marks.
		const run = this.featureWriteQueue.then(
			() => this.setFeatureSettingsNow(definition, value, options),
			() => this.setFeatureSettingsNow(definition, value, options),
		);
		this.featureWriteQueue = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	private async setFeatureSettingsNow<TSchema extends TObject>(
		definition: FeatureSettingsDefinition<TSchema>,
		value: Static<TSchema>,
		options?: { scope?: "global" | "project" },
	): Promise<FeatureSettingsWriteResult> {
		assertFeatureSettingsDefinition(definition);

		const issues: string[] = [];
		for (const error of Value.Errors(definition.schema, value)) {
			issues.push(error.instancePath ? `${error.instancePath}: ${error.message}` : error.message);
		}
		if (issues.length > 0) return { kind: "invalid", issues };
		try {
			const semantic = definition.validate?.(value) ?? [];
			if (semantic.length > 0) return { kind: "invalid", issues: [...semantic] };
		} catch (error) {
			return { kind: "failed", message: error instanceof Error ? error.message : String(error) };
		}

		const scope = options?.scope ?? "global";
		const scopedSettings = scope === "global" ? this.globalSettings : this.projectSettings;
		if (hasNewerFeatureSettings(scopedSettings, definition.namespace, definition.version)) {
			return {
				kind: "readonly",
				reason: `Feature settings "${definition.namespace}" in ${scope} settings were written by a newer build; leaving them read-only`,
			};
		}
		if (scope === "global") {
			if (this.globalSettingsReadOnly) {
				return {
					kind: "readonly",
					reason: `Settings file ${this.settingsPaths.global ?? "global settings"} is read-only`,
				};
			}
			if (this.globalSettingsLoadError) {
				return {
					kind: "readonly",
					reason: `Settings file ${this.settingsPaths.global ?? "global settings"} failed to load`,
				};
			}
		} else {
			if (!this.projectTrusted) return { kind: "readonly", reason: "Project is not trusted" };
			if (this.projectSettingsReadOnly) {
				return {
					kind: "readonly",
					reason: `Settings file ${this.settingsPaths.project ?? "project settings"} is read-only`,
				};
			}
			if (this.projectSettingsLoadError) {
				return {
					kind: "readonly",
					reason: `Settings file ${this.settingsPaths.project ?? "project settings"} failed to load`,
				};
			}
		}

		const errorStart = this.errors.length;
		if (scope === "global") {
			this.writeFeatureValue(this.globalSettings, definition.namespace, value, definition.version);
			this.markModified("features", definition.namespace);
			this.markModified("featureSettingsVersions", definition.namespace);
			this.save();
		} else {
			this.assertProjectTrustedForWrite();
			const projectSettings = structuredClone(this.projectSettings);
			this.writeFeatureValue(projectSettings, definition.namespace, value, definition.version);
			this.markProjectModified("features", definition.namespace);
			this.markProjectModified("featureSettingsVersions", definition.namespace);
			this.saveProjectSettings(projectSettings);
		}
		await this.flush();

		const writeErrors = this.errors.slice(errorStart).filter((entry) => entry.scope === scope);
		const conflict = writeErrors.find(
			(entry) => entry.conflict?.field === "features" && entry.conflict.nestedKey === definition.namespace,
		);
		if (conflict) {
			this.revertFeatureWrite(scope, definition.namespace);
			return { kind: "conflict", namespace: definition.namespace };
		}
		const failure = writeErrors.find((entry) => entry !== conflict);
		if (failure) {
			this.revertFeatureWrite(scope, definition.namespace);
			return { kind: "failed", message: failure.error.message };
		}
		return { kind: "saved" };
	}

	private featureObject(settings: Settings): Record<string, unknown> {
		const features = settings.features;
		return isMergeableObject(features) ? { ...features } : {};
	}

	private featureValue(settings: Settings, namespace: string): unknown {
		const features = settings.features;
		return isMergeableObject(features) ? features[namespace] : undefined;
	}

	/** Write a feature value and its schema version into the same scope, matching what load expects. */
	private writeFeatureValue(settings: Settings, namespace: string, value: unknown, version: number): void {
		const features = this.featureObject(settings);
		features[namespace] = structuredClone(value);
		settings.features = features as Settings["features"];
		const versions = isMergeableObject(settings.featureSettingsVersions)
			? { ...settings.featureSettingsVersions }
			: {};
		versions[namespace] = version;
		settings.featureSettingsVersions = versions;
	}

	/** Restore the in-memory layer to the value that is actually on disk after a failed write. */
	private revertFeatureWrite(scope: SettingsScope, namespace: string): void {
		const loaded = scope === "global" ? this.loadedGlobalSettings : this.loadedProjectSettings;
		const target = scope === "global" ? this.globalSettings : this.projectSettings;
		const features = this.featureObject(target);
		const onDisk = this.featureValue(loaded, namespace);
		if (onDisk === undefined) delete features[namespace];
		else features[namespace] = structuredClone(onDisk);
		target.features = features as Settings["features"];
		const versions = isMergeableObject(loaded.featureSettingsVersions) ? loaded.featureSettingsVersions : {};
		const targetVersions = isMergeableObject(target.featureSettingsVersions)
			? { ...target.featureSettingsVersions }
			: {};
		const onDiskVersion = versions[namespace];
		if (onDiskVersion === undefined) delete targetVersions[namespace];
		else targetVersions[namespace] = onDiskVersion;
		target.featureSettingsVersions = targetVersions;
		this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
	}

	getGlobalSettings(): Settings {
		return structuredClone(this.globalSettings);
	}

	getProjectSettings(): Settings {
		return structuredClone(this.projectSettings);
	}

	isProjectTrusted(): boolean {
		return this.projectTrusted;
	}

	/** Path of a settings layer, as used by the loader and by diagnostics. */
	getSettingsPath(scope: SettingsScope): string | undefined {
		return this.settingsPaths[scope];
	}

	/**
	 * Whether any settings layer failed to parse during the last load. The approval gate treats
	 * this as a setup failure: a ruleset that could not be read is not a ruleset that allows.
	 */
	hasSettingsLoadFailure(): boolean {
		return this.globalSettingsLoadFailed || this.projectSettingsLoadFailed;
	}

	/** Effective approval mode and the layer that supplied it. */
	getApprovalModeState(): ApprovalModeState {
		if (this.cliApprovalModeOverride !== undefined) {
			return { mode: this.cliApprovalModeOverride, source: "cli" };
		}
		const projectMode = this.projectSettings.approvalMode;
		if (isApprovalMode(projectMode)) {
			return { mode: projectMode, source: "project" };
		}
		if (this.sessionApprovalModeOverride !== undefined) {
			return { mode: this.sessionApprovalModeOverride, source: "session" };
		}
		const globalMode = this.globalSettings.approvalMode;
		if (isApprovalMode(globalMode)) {
			return { mode: globalMode, source: "global" };
		}
		return { mode: SETTINGS_DEFAULTS.approvalMode, source: "default" };
	}

	/** Effective approval mode. Unknown values fall back to the safe default. */
	getApprovalMode(): ApprovalMode {
		return this.getApprovalModeState().mode;
	}

	/** Whether `/approval` can persist to the global settings layer. */
	getApprovalModeWriteStatus(): ApprovalModeWriteStatus {
		const path = this.settingsPaths.global ?? this.storage.pathFor?.("global") ?? "global settings";
		if (this.globalSettingsReadOnly) {
			return { writable: false, reason: `Settings file ${path} is read-only` };
		}
		if (this.globalSettingsLoadError) {
			return { writable: false, reason: `Settings file ${path} failed to load` };
		}
		return { writable: true };
	}

	/**
	 * Apply an approval mode to this process and wait for the global settings write to settle.
	 * A project layer or process override can still win. The result is `saved` only when the
	 * on-disk global value matches the requested mode; a conflict or write failure is `unsaved`
	 * and reports the effective process state plus the on-disk mode.
	 */
	async setApprovalMode(mode: ApprovalMode): Promise<ApprovalModeSaveResult> {
		if (!isApprovalMode(mode)) {
			throw new Error(`Invalid approval mode "${String(mode)}". Valid values: ${APPROVAL_MODES.join(", ")}`);
		}
		const errorStart = this.errors.length;
		const hasCliOverride = this.cliApprovalModeOverride !== undefined;
		const hasProjectMode = isApprovalMode(this.projectSettings.approvalMode);
		this.globalSettings.approvalMode = mode;
		this.markModified("approvalMode");
		this.save();
		await this.flush();

		let diskMode: ApprovalMode | undefined;
		let diskReadError: Error | undefined;
		try {
			diskMode = this.readGlobalApprovalModeFromDisk();
		} catch (error) {
			diskReadError = error instanceof Error ? error : new Error(String(error));
		}
		if (diskMode === mode) {
			this.sessionApprovalModeOverride = undefined;
			return { kind: "saved", state: this.getApprovalModeState() };
		}

		// The global layer did not accept the value. Restore it to what is actually on disk so a
		// later unrelated save cannot silently persist the failed choice, then expose the selected
		// mode as a session override when no higher-priority layer owns the decision.
		if (diskMode === undefined) {
			delete this.globalSettings.approvalMode;
		} else {
			this.globalSettings.approvalMode = diskMode;
		}
		this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
		if (!hasCliOverride && !hasProjectMode) {
			this.sessionApprovalModeOverride = mode;
		}

		const writeStatus = this.getApprovalModeWriteStatus();
		const recordedError = this.errors.slice(errorStart).findLast((entry) => entry.scope === "global")?.error;
		const error =
			recordedError ??
			(writeStatus.reason === undefined ? undefined : new Error(writeStatus.reason)) ??
			diskReadError ??
			new Error("approval mode was not written to disk");
		return {
			kind: "unsaved",
			state: this.getApprovalModeState(),
			...(diskMode === undefined ? {} : { diskMode }),
			error,
		};
	}

	/** Read the persisted global mode without creating, migrating or rewriting the file. */
	private readGlobalApprovalModeFromDisk(): ApprovalMode | undefined {
		let mode: ApprovalMode | undefined;
		this.storage.withLock("global", (current) => {
			if (current === undefined) return undefined;
			const parsed = parseSettingsFile(current);
			const validation = validateSettingsValues(parsed.settings);
			const persisted = validation.settings.approvalMode;
			if (isApprovalMode(persisted)) mode = persisted;
			return undefined;
		});
		return mode;
	}

	/** Apply a CLI mode override such as `--approval-mode`. */
	setApprovalModeOverride(mode: ApprovalMode): void {
		if (!isApprovalMode(mode)) {
			throw new Error(`Invalid approval mode "${String(mode)}". Valid values: ${APPROVAL_MODES.join(", ")}`);
		}
		this.cliApprovalModeOverride = mode;
	}

	/** Effective approval rules, with project rules merged over global rules. */
	getApprovalRules(): Record<string, ApprovalRule> {
		return sanitizeApprovalRules(this.settings.tools?.approval);
	}

	/** Approval rules of one layer, used to keep a global deny absolute over a project allow. */
	getGlobalApprovalRules(): Record<string, ApprovalRule> {
		return sanitizeApprovalRules(this.globalSettings.tools?.approval);
	}

	getProjectApprovalRules(): Record<string, ApprovalRule> {
		return sanitizeApprovalRules(this.projectSettings.tools?.approval);
	}

	setProjectTrusted(trusted: boolean): void {
		if (this.projectTrusted === trusted) {
			return;
		}

		this.projectTrusted = trusted;
		this.modifiedProjectFields.clear();
		this.modifiedProjectNestedFields.clear();

		if (!trusted) {
			this.projectSettings = {};
			this.loadedProjectSettings = {};
			this.projectGeneration = undefined;
			this.projectSettingsLoadError = null;
			this.projectSettingsLoadFailed = false;
			this.projectSettingsReadOnly = false;
			this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
			return;
		}

		const projectLoad = SettingsManager.tryLoadFromStorage(
			this.storage,
			"project",
			trusted,
			this.settingsPaths.project,
		);
		this.projectSettings = projectLoad.settings;
		this.loadedProjectSettings = structuredClone(projectLoad.settings);
		this.projectGeneration = computeGeneration(projectLoad.content);
		this.projectSettingsLoadFailed = projectLoad.error !== null;
		this.projectSettingsLoadError = projectLoad.quarantined ? null : projectLoad.error;
		this.projectSettingsReadOnly = projectLoad.readOnly;
		for (const message of projectLoad.warnings) this.recordWarning("project", message);
		if (projectLoad.error) {
			this.recordError("project", projectLoad.error);
		}
		this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
	}

	async reload(): Promise<void> {
		await this.writeQueue;
		const globalLoad = SettingsManager.tryLoadFromStorage(this.storage, "global", true, this.settingsPaths.global);
		this.globalSettingsLoadFailed = globalLoad.error !== null;
		this.globalSettingsReadOnly = globalLoad.readOnly;
		for (const message of globalLoad.warnings) this.recordWarning("global", message);
		if (!globalLoad.error) {
			this.globalSettings = globalLoad.settings;
			this.loadedGlobalSettings = structuredClone(globalLoad.settings);
			this.globalGeneration = computeGeneration(globalLoad.content);
			this.globalSettingsLoadError = null;
		} else {
			this.globalSettingsLoadError = globalLoad.quarantined ? null : globalLoad.error;
			if (globalLoad.quarantined) {
				// The invalid file is gone, so the next save starts from an empty baseline.
				this.loadedGlobalSettings = {};
				this.globalGeneration = undefined;
			}
			this.recordError("global", globalLoad.error);
		}

		this.modifiedFields.clear();
		this.modifiedNestedFields.clear();
		this.modifiedProjectFields.clear();
		this.modifiedProjectNestedFields.clear();

		const projectLoad = SettingsManager.tryLoadFromStorage(
			this.storage,
			"project",
			this.projectTrusted,
			this.settingsPaths.project,
		);
		this.projectSettingsLoadFailed = projectLoad.error !== null;
		this.projectSettingsReadOnly = projectLoad.readOnly;
		for (const message of projectLoad.warnings) this.recordWarning("project", message);
		if (!projectLoad.error) {
			this.projectSettings = projectLoad.settings;
			this.loadedProjectSettings = structuredClone(projectLoad.settings);
			this.projectGeneration = computeGeneration(projectLoad.content);
			this.projectSettingsLoadError = null;
		} else {
			this.projectSettingsLoadError = projectLoad.quarantined ? null : projectLoad.error;
			if (projectLoad.quarantined) {
				// The invalid file is gone, so the next save starts from an empty baseline.
				this.loadedProjectSettings = {};
				this.projectGeneration = undefined;
			}
			this.recordError("project", projectLoad.error);
		}

		this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
	}

	/** Apply additional overrides on top of current settings */
	applyOverrides(overrides: Partial<Settings>): void {
		if (overrides.approvalMode !== undefined) {
			if (!isApprovalMode(overrides.approvalMode)) {
				throw new Error(
					`Invalid approval mode "${String(overrides.approvalMode)}". Valid values: ${APPROVAL_MODES.join(", ")}`,
				);
			}
			this.sessionApprovalModeOverride = overrides.approvalMode;
		}
		this.settings = deepMergeSettings(this.settings, overrides);
	}

	/** Mark a global field as modified during this session */
	private markModified(field: keyof Settings, nestedKey?: string): void {
		this.modifiedFields.add(field);
		if (nestedKey) {
			if (!this.modifiedNestedFields.has(field)) {
				this.modifiedNestedFields.set(field, new Set());
			}
			this.modifiedNestedFields.get(field)!.add(nestedKey);
		}
	}

	/** Mark a project field as modified during this session */
	private markProjectModified(field: keyof Settings, nestedKey?: string): void {
		this.modifiedProjectFields.add(field);
		if (nestedKey) {
			if (!this.modifiedProjectNestedFields.has(field)) {
				this.modifiedProjectNestedFields.set(field, new Set());
			}
			this.modifiedProjectNestedFields.get(field)!.add(nestedKey);
		}
	}

	private assertProjectTrustedForWrite(): void {
		if (!this.projectTrusted) {
			throw new Error("Project is not trusted; refusing to write project settings");
		}
	}

	private recordError(scope: SettingsScope, error: unknown, conflict?: SettingsError["conflict"]): void {
		const settingsError = toSettingsError(scope, error, this.settingsPaths[scope], conflict);
		this.errors.push(settingsError);
		this.errorHandler?.(settingsError);
	}

	private recordWarning(scope: SettingsScope, message: string): void {
		this.warnings.push({
			scope,
			...(this.settingsPaths[scope] ? { path: this.settingsPaths[scope] } : {}),
			message,
		});
	}

	private clearModifiedScope(scope: SettingsScope): void {
		if (scope === "global") {
			this.modifiedFields.clear();
			this.modifiedNestedFields.clear();
			return;
		}

		this.modifiedProjectFields.clear();
		this.modifiedProjectNestedFields.clear();
	}

	private enqueueWrite(scope: SettingsScope, task: () => void): void {
		this.writeQueue = this.writeQueue
			.then(() => {
				if (scope === "project") {
					this.assertProjectTrustedForWrite();
				}
				task();
				this.clearModifiedScope(scope);
			})
			.catch((error) => {
				this.recordError(scope, error);
			});
	}

	private cloneModifiedNestedFields(source: Map<keyof Settings, Set<string>>): Map<keyof Settings, Set<string>> {
		const snapshot = new Map<keyof Settings, Set<string>>();
		for (const [key, value] of source.entries()) {
			snapshot.set(key, new Set(value));
		}
		return snapshot;
	}

	private persistScopedSettings(
		scope: SettingsScope,
		snapshotSettings: Settings,
		modifiedFields: Set<keyof Settings>,
		modifiedNestedFields: Map<keyof Settings, Set<string>>,
	): void {
		let written: string | undefined;
		this.storage.withLock(
			scope,
			(current) => {
				const parsedFile: ParsedSettingsFile = current ? parseSettingsFile(current) : { settings: {}, issues: [] };
				if (parsedFile.schemaVersion !== undefined && parsedFile.schemaVersion > CURRENT_SETTINGS_VERSION) {
					const path = this.settingsPaths[scope] ?? this.storage.pathFor?.(scope) ?? scope;
					throw new Error(
						`Settings file ${path} has schemaVersion ${parsedFile.schemaVersion}, newer than ${CURRENT_SETTINGS_VERSION}; refusing to write.`,
					);
				}
				const { settings: migratedFileSettings, migrated } = SettingsManager.migrateSettings(
					parsedFile.settings,
					parsedFile.schemaVersion ?? 1,
				);
				const validation = validateSettingsValues(migratedFileSettings as Record<string, unknown>);
				const currentFileSettings = validation.settings as Settings;
				const mergedSettings: Settings = { ...currentFileSettings };

				const loadedSnapshot = scope === "global" ? this.loadedGlobalSettings : this.loadedProjectSettings;
				const loadedGeneration = scope === "global" ? this.globalGeneration : this.projectGeneration;
				// The file changed since load only when its content hash differs. On the common unchanged
				// path the per-field comparison is skipped, so a fresh save pays no deep-equality cost.
				const fileChanged = loadedGeneration?.hash !== computeGeneration(current)?.hash;

				for (const field of modifiedFields) {
					const value = snapshotSettings[field];
					if (modifiedNestedFields.has(field) && typeof value === "object" && value !== null) {
						const nestedModified = modifiedNestedFields.get(field)!;
						const baseNested = (currentFileSettings[field] as Record<string, unknown>) ?? {};
						const inMemoryNested = value as Record<string, unknown>;
						const mergedNested = { ...baseNested };
						for (const nestedKey of nestedModified) {
							if (
								fileChanged &&
								!isDeepStrictEqual(this.nestedValueAt(loadedSnapshot, field, nestedKey), baseNested[nestedKey])
							) {
								this.recordConflict(scope, field, nestedKey);
								continue;
							}
							mergedNested[nestedKey] = inMemoryNested[nestedKey];
						}
						(mergedSettings as Record<string, unknown>)[field] = mergedNested;
					} else {
						if (fileChanged && !isDeepStrictEqual(loadedSnapshot[field], currentFileSettings[field])) {
							this.recordConflict(scope, field);
							continue;
						}
						(mergedSettings as Record<string, unknown>)[field] = value;
					}
				}

				// Before the first migration of a file, keep one `.bak` of the pre-migration bytes. A
				// failed backup aborts the write: overwriting the only copy of the user's file without
				// the promised backup is worse than leaving it unchanged. enqueueWrite records the error.
				if (migrated) {
					const path = this.settingsPaths[scope] ?? this.storage.pathFor?.(scope);
					if (path) {
						try {
							copyFileSync(path, `${path}.bak`);
						} catch (error) {
							throw new Error(
								`Failed to back up ${path} before migration: ${error instanceof Error ? error.message : String(error)}`,
							);
						}
					}
				}

				written = serializeSettingsFile(mergedSettings as Record<string, unknown>, CURRENT_SETTINGS_VERSION);
				return written;
			},
			{ write: true },
		);

		// After the lock is released the file holds exactly `written`. Recording that as this
		// session's baseline keeps the next save from mistaking our own write for an external change.
		if (written === undefined) return;
		const writtenSettings = parseSettingsFile(written).settings as Settings;
		if (scope === "global") {
			this.loadedGlobalSettings = writtenSettings;
			this.globalGeneration = computeGeneration(written);
		} else {
			this.loadedProjectSettings = writtenSettings;
			this.projectGeneration = computeGeneration(written);
		}
	}

	private nestedValueAt(settings: Settings, field: keyof Settings, nestedKey: string): unknown {
		const value = settings[field];
		return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[nestedKey] : undefined;
	}

	private recordConflict(scope: SettingsScope, field: keyof Settings, nestedKey?: string): void {
		const name = nestedKey ? `${String(field)}.${nestedKey}` : String(field);
		this.recordError(
			scope,
			new Error(`Settings field "${name}" changed on disk since load; keeping the on-disk value.`),
			{ field: String(field), ...(nestedKey ? { nestedKey } : {}) },
		);
	}

	private save(): void {
		this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);

		if (this.globalSettingsLoadError || this.globalSettingsReadOnly) {
			return;
		}

		const snapshotGlobalSettings = structuredClone(this.globalSettings);
		const modifiedFields = new Set(this.modifiedFields);
		const modifiedNestedFields = this.cloneModifiedNestedFields(this.modifiedNestedFields);

		this.enqueueWrite("global", () => {
			this.persistScopedSettings("global", snapshotGlobalSettings, modifiedFields, modifiedNestedFields);
		});
	}

	private saveProjectSettings(settings: Settings): void {
		this.assertProjectTrustedForWrite();
		this.projectSettings = structuredClone(settings);
		this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);

		if (this.projectSettingsLoadError || this.projectSettingsReadOnly) {
			return;
		}

		const snapshotProjectSettings = structuredClone(this.projectSettings);
		const modifiedFields = new Set(this.modifiedProjectFields);
		const modifiedNestedFields = this.cloneModifiedNestedFields(this.modifiedProjectNestedFields);
		this.enqueueWrite("project", () => {
			this.persistScopedSettings("project", snapshotProjectSettings, modifiedFields, modifiedNestedFields);
		});
	}

	private updateProjectSettings(
		field: keyof Settings,
		update: (settings: Settings) => void,
		nestedKey?: string,
	): void {
		this.assertProjectTrustedForWrite();
		const projectSettings = structuredClone(this.projectSettings);
		update(projectSettings);
		this.markProjectModified(field, nestedKey);
		this.saveProjectSettings(projectSettings);
	}

	async flush(): Promise<void> {
		await this.writeQueue;
	}

	drainErrors(): SettingsError[] {
		const drained = [...this.errors];
		this.errors = [];
		return drained;
	}

	drainWarnings(): SettingsWarning[] {
		const drained = [...this.warnings];
		this.warnings = [];
		return drained;
	}

	/** Observe settings errors as they happen (a save conflict or a parse/quarantine error). */
	setErrorHandler(handler: ((error: SettingsError) => void) | undefined): void {
		this.errorHandler = handler;
	}

	getLastChangelogVersion(): string | undefined {
		return this.settings.lastChangelogVersion;
	}

	setLastChangelogVersion(version: string): void {
		this.globalSettings.lastChangelogVersion = version;
		this.markModified("lastChangelogVersion");
		this.save();
	}

	getExtensionChangelogVersion(key: string): string | undefined {
		return this.settings.extensionChangelogVersions?.[key];
	}

	setExtensionChangelogVersion(key: string, version: string): void {
		this.globalSettings.extensionChangelogVersions = {
			...(this.globalSettings.extensionChangelogVersions ?? {}),
			[key]: version,
		};
		this.markModified("extensionChangelogVersions", key);
		this.save();
	}

	getSessionDir(): string | undefined {
		const sessionDir = this.settings.sessionDir;
		return sessionDir ? normalizePath(sessionDir) : sessionDir;
	}

	getDefaultProvider(): string | undefined {
		return this.settings.defaultProvider;
	}

	getDefaultModel(): string | undefined {
		return this.settings.defaultModel;
	}

	setDefaultProvider(provider: string): void {
		this.globalSettings.defaultProvider = provider;
		this.markModified("defaultProvider");
		this.save();
	}

	setDefaultModel(modelId: string): void {
		this.globalSettings.defaultModel = modelId;
		this.markModified("defaultModel");
		this.save();
	}

	setDefaultModelAndProvider(provider: string, modelId: string): void {
		this.globalSettings.defaultProvider = provider;
		this.globalSettings.defaultModel = modelId;
		this.markModified("defaultProvider");
		this.markModified("defaultModel");
		this.save();
	}

	getSteeringMode(): "all" | "one-at-a-time" {
		return this.settings.steeringMode || SETTINGS_DEFAULTS.steeringMode;
	}

	setSteeringMode(mode: "all" | "one-at-a-time"): void {
		this.globalSettings.steeringMode = mode;
		this.markModified("steeringMode");
		this.save();
	}

	getFollowUpMode(): "all" | "one-at-a-time" {
		return this.settings.followUpMode || SETTINGS_DEFAULTS.followUpMode;
	}

	setFollowUpMode(mode: "all" | "one-at-a-time"): void {
		this.globalSettings.followUpMode = mode;
		this.markModified("followUpMode");
		this.save();
	}

	getThemeSetting(): string | undefined {
		const value = this.settings.theme;
		if (typeof value === "string") return value;
		return undefined;
	}

	getTheme(): string | undefined {
		const theme = this.getThemeSetting();
		return theme?.includes("/") ? undefined : theme;
	}

	setTheme(theme: string): void {
		this.globalSettings.theme = theme;
		this.markModified("theme");
		this.save();
	}

	getDefaultThinkingLevel(): ThinkingLevel | undefined {
		return this.settings.defaultThinkingLevel;
	}

	setDefaultThinkingLevel(level: ThinkingLevel): void {
		this.globalSettings.defaultThinkingLevel = level;
		this.markModified("defaultThinkingLevel");
		this.save();
	}

	getModelThinkingLevel(provider: string, modelId: string): ThinkingLevel | undefined {
		return this.settings.modelThinkingLevels?.[`${provider}/${modelId}`];
	}

	getAllModelThinkingLevels(): Record<string, ThinkingLevel> {
		return { ...(this.settings.modelThinkingLevels ?? {}) };
	}

	setModelThinkingLevel(provider: string, modelId: string, level: ThinkingLevel): void {
		if (!this.globalSettings.modelThinkingLevels) {
			this.globalSettings.modelThinkingLevels = {};
		}
		this.globalSettings.modelThinkingLevels[`${provider}/${modelId}`] = level;
		this.markModified("modelThinkingLevels");
		this.save();
	}

	removeModelThinkingLevel(provider: string, modelId: string): void {
		if (!this.globalSettings.modelThinkingLevels) return;
		delete this.globalSettings.modelThinkingLevels[`${provider}/${modelId}`];
		if (Object.keys(this.globalSettings.modelThinkingLevels).length === 0) {
			delete this.globalSettings.modelThinkingLevels;
		}
		this.markModified("modelThinkingLevels");
		this.save();
	}

	getTransport(): TransportSetting {
		return this.settings.transport ?? SETTINGS_DEFAULTS.transport;
	}

	setTransport(transport: TransportSetting): void {
		this.globalSettings.transport = transport;
		this.markModified("transport");
		this.save();
	}

	getSessionShareDestination(): SessionShareDestination {
		const destination = this.settings.sessionShareDestination;
		return destination === "gist" ? destination : SETTINGS_DEFAULTS.sessionShareDestination;
	}

	setSessionShareDestination(destination: SessionShareDestination): void {
		this.globalSettings.sessionShareDestination = destination;
		this.markModified("sessionShareDestination");
		this.save();
	}

	getCompactionEnabled(): boolean {
		return this.settings.compaction?.enabled ?? SETTINGS_DEFAULTS.compaction.enabled;
	}

	setCompactionEnabled(enabled: boolean): void {
		if (!this.globalSettings.compaction) {
			this.globalSettings.compaction = {};
		}
		this.globalSettings.compaction.enabled = enabled;
		this.markModified("compaction", "enabled");
		this.save();
	}

	private getCompactionTokenSetting(
		field: keyof CompactionModelOverride,
		model?: Pick<Model<string>, "provider" | "id">,
	): number {
		const compaction = this.settings.compaction;
		const ordinary = compaction?.[field];
		if (ordinary !== undefined && (typeof ordinary !== "number" || !Number.isSafeInteger(ordinary) || ordinary < 0)) {
			throw new Error(
				`Invalid compaction.${field} setting: ${String(ordinary)}. Expected a non-negative safe integer.`,
			);
		}

		const modelKey = model ? `${model.provider}/${model.id}` : undefined;
		const entry = modelKey !== undefined ? compaction?.modelOverrides?.[modelKey] : undefined;
		if (entry !== undefined && !isMergeableObject(entry)) {
			throw new Error(
				`Invalid compaction.modelOverrides["${modelKey}"] setting: ${String(entry)}. Expected an object.`,
			);
		}
		const override = entry?.[field];
		if (override !== undefined && (typeof override !== "number" || !Number.isSafeInteger(override) || override < 0)) {
			throw new Error(
				`Invalid compaction.modelOverrides["${modelKey}"].${field} setting: ${String(override)}. Expected a non-negative safe integer.`,
			);
		}
		return override ?? ordinary ?? DEFAULT_COMPACTION_TOKEN_SETTINGS[field];
	}

	getCompactionReserveTokens(model?: Pick<Model<string>, "provider" | "id">): number {
		return this.getCompactionTokenSetting("reserveTokens", model);
	}

	getCompactionKeepRecentTokens(model?: Pick<Model<string>, "provider" | "id">): number {
		return this.getCompactionTokenSetting("keepRecentTokens", model);
	}

	/** Resolve each token setting through model override, ordinary setting, then built-in default. */
	getCompactionSettings(model?: Pick<Model<string>, "provider" | "id">): {
		enabled: boolean;
		reserveTokens: number;
		keepRecentTokens: number;
	} {
		return {
			enabled: this.getCompactionEnabled(),
			reserveTokens: this.getCompactionReserveTokens(model),
			keepRecentTokens: this.getCompactionKeepRecentTokens(model),
		};
	}

	getBranchSummarySettings(): { reserveTokens: number; skipPrompt: boolean } {
		return {
			reserveTokens: this.settings.branchSummary?.reserveTokens ?? SETTINGS_DEFAULTS.branchSummary.reserveTokens,
			skipPrompt: this.settings.branchSummary?.skipPrompt ?? SETTINGS_DEFAULTS.branchSummary.skipPrompt,
		};
	}

	getBranchSummarySkipPrompt(): boolean {
		return this.settings.branchSummary?.skipPrompt ?? SETTINGS_DEFAULTS.branchSummary.skipPrompt;
	}

	getRetryEnabled(): boolean {
		return this.settings.retry?.enabled ?? SETTINGS_DEFAULTS.retry.enabled;
	}

	setRetryEnabled(enabled: boolean): void {
		if (!this.globalSettings.retry) {
			this.globalSettings.retry = {};
		}
		this.globalSettings.retry.enabled = enabled;
		this.markModified("retry", "enabled");
		this.save();
	}

	getRetrySettings(): { enabled: boolean; maxRetries: number; baseDelayMs: number; maxAgentDelayMs: number } {
		return {
			enabled: this.getRetryEnabled(),
			maxRetries: this.settings.retry?.maxRetries ?? SETTINGS_DEFAULTS.retry.maxRetries,
			baseDelayMs: this.settings.retry?.baseDelayMs ?? SETTINGS_DEFAULTS.retry.baseDelayMs,
			maxAgentDelayMs: this.settings.retry?.maxAgentDelayMs ?? SETTINGS_DEFAULTS.retry.maxAgentDelayMs,
		};
	}

	getHttpIdleTimeoutMs(): number {
		return parseTimeoutSetting(this.settings.httpIdleTimeoutMs, "httpIdleTimeoutMs") ?? DEFAULT_HTTP_IDLE_TIMEOUT_MS;
	}

	setHttpIdleTimeoutMs(timeoutMs: number): void {
		if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
			throw new Error(`Invalid httpIdleTimeoutMs setting: ${String(timeoutMs)}`);
		}
		this.globalSettings.httpIdleTimeoutMs = Math.floor(timeoutMs);
		this.markModified("httpIdleTimeoutMs");
		this.save();
	}

	/** Read from global settings only because warming costs money. */
	getCacheWarmingMode(): CacheWarmingMode {
		const mode = this.globalSettings.cacheWarming;
		return mode !== undefined && CACHE_WARMING_MODES.includes(mode) ? mode : SETTINGS_DEFAULTS.cacheWarming;
	}

	setCacheWarmingMode(mode: CacheWarmingMode): void {
		this.globalSettings.cacheWarming = mode;
		this.markModified("cacheWarming");
		this.save();
	}

	getProviderRetrySettings(): { timeoutMs?: number; maxRetries?: number; maxRetryDelayMs: number } {
		return {
			timeoutMs: this.settings.retry?.provider?.timeoutMs,
			maxRetries: this.settings.retry?.provider?.maxRetries,
			maxRetryDelayMs:
				this.settings.retry?.provider?.maxRetryDelayMs ?? SETTINGS_DEFAULTS.retry.provider.maxRetryDelayMs,
		};
	}

	getWebSocketConnectTimeoutMs(): number | undefined {
		return parseTimeoutSetting(this.settings.websocketConnectTimeoutMs, "websocketConnectTimeoutMs");
	}

	getHideThinkingBlock(): boolean {
		return this.settings.hideThinkingBlock ?? SETTINGS_DEFAULTS.hideThinkingBlock;
	}

	getExternalEditorCommand(): string {
		const configuredEditor = this.settings.externalEditor;
		if (typeof configuredEditor === "string" && configuredEditor.trim() !== "") {
			return configuredEditor;
		}
		const environmentEditor = process.env.VISUAL || process.env.EDITOR;
		if (environmentEditor) {
			return environmentEditor;
		}
		return process.platform === "win32" ? "notepad" : "nano";
	}

	setHideThinkingBlock(hide: boolean): void {
		this.globalSettings.hideThinkingBlock = hide;
		this.markModified("hideThinkingBlock");
		this.save();
	}

	getShellPath(): string | undefined {
		const shellPath = this.settings.shellPath;
		return shellPath ? normalizePath(shellPath) : shellPath;
	}

	setShellPath(path: string | undefined): void {
		this.globalSettings.shellPath = path;
		this.markModified("shellPath");
		this.save();
	}

	getQuietStartup(): QuietStartup {
		const value = this.settings.quietStartup;
		return value === true || value === "header" ? value : SETTINGS_DEFAULTS.quietStartup;
	}

	setQuietStartup(quiet: QuietStartup): void {
		this.globalSettings.quietStartup = quiet;
		this.markModified("quietStartup");
		this.save();
	}

	getDefaultProjectTrust(): DefaultProjectTrust {
		const value = this.globalSettings.defaultProjectTrust;
		return value === "always" || value === "never" ? value : SETTINGS_DEFAULTS.defaultProjectTrust;
	}

	setDefaultProjectTrust(defaultProjectTrust: DefaultProjectTrust): void {
		this.globalSettings.defaultProjectTrust = defaultProjectTrust;
		this.markModified("defaultProjectTrust");
		this.save();
	}

	getShellCommandPrefix(): string | undefined {
		return this.settings.shellCommandPrefix;
	}

	setShellCommandPrefix(prefix: string | undefined): void {
		this.globalSettings.shellCommandPrefix = prefix;
		this.markModified("shellCommandPrefix");
		this.save();
	}

	getNpmCommand(): string[] | undefined {
		return this.settings.npmCommand ? [...this.settings.npmCommand] : undefined;
	}

	setNpmCommand(command: string[] | undefined): void {
		this.globalSettings.npmCommand = command ? [...command] : undefined;
		this.markModified("npmCommand");
		this.save();
	}

	getCollapseChangelog(): boolean {
		return this.settings.collapseChangelog ?? SETTINGS_DEFAULTS.collapseChangelog;
	}

	setCollapseChangelog(collapse: boolean): void {
		this.globalSettings.collapseChangelog = collapse;
		this.markModified("collapseChangelog");
		this.save();
	}

	getEnableAnalytics(): boolean {
		return this.settings.enableAnalytics ?? SETTINGS_DEFAULTS.enableAnalytics;
	}

	getTrackingId(): string | undefined {
		return this.settings.trackingId;
	}

	/** Set the analytics opt-in preference; generates a tracking identifier on first opt-in */
	setEnableAnalytics(enabled: boolean): void {
		this.globalSettings.enableAnalytics = enabled;
		this.markModified("enableAnalytics");
		if (enabled && !this.globalSettings.trackingId) {
			this.globalSettings.trackingId = randomUUID();
			this.markModified("trackingId");
		}
		this.save();
	}

	/**
	 * Stable ID of this installation, e.g. sent to OpenAI as its agent host ID.
	 * Created on first use. Project settings are ignored so a committed project
	 * settings file cannot give every clone the same ID.
	 */
	getOrCreateDeviceId(): string {
		if (!this.globalSettings.deviceId) {
			this.globalSettings.deviceId = randomUUID();
			this.markModified("deviceId");
			this.save();
		}
		return this.globalSettings.deviceId;
	}

	getPackages(): PackageSource[] {
		return [...(this.settings.packages ?? [])];
	}

	setPackages(packages: PackageSource[]): void {
		this.globalSettings.packages = packages;
		this.markModified("packages");
		this.save();
	}

	setProjectPackages(packages: PackageSource[]): void {
		this.updateProjectSettings("packages", (settings) => {
			settings.packages = packages;
		});
	}

	getExtensionPaths(): string[] {
		return [...(this.settings.extensions ?? [])];
	}

	setExtensionPaths(paths: string[]): void {
		this.globalSettings.extensions = paths;
		this.markModified("extensions");
		this.save();
	}

	setProjectExtensionPaths(paths: string[]): void {
		this.updateProjectSettings("extensions", (settings) => {
			settings.extensions = paths;
		});
	}

	getSkillPaths(): string[] {
		return [...(this.settings.skills ?? [])];
	}

	setSkillPaths(paths: string[]): void {
		this.globalSettings.skills = paths;
		this.markModified("skills");
		this.save();
	}

	setProjectSkillPaths(paths: string[]): void {
		this.updateProjectSettings("skills", (settings) => {
			settings.skills = paths;
		});
	}

	getPromptTemplatePaths(): string[] {
		return [...(this.settings.prompts ?? [])];
	}

	setPromptTemplatePaths(paths: string[]): void {
		this.globalSettings.prompts = paths;
		this.markModified("prompts");
		this.save();
	}

	setProjectPromptTemplatePaths(paths: string[]): void {
		this.updateProjectSettings("prompts", (settings) => {
			settings.prompts = paths;
		});
	}

	getThemePaths(): string[] {
		return [...(this.settings.themes ?? [])];
	}

	setThemePaths(paths: string[]): void {
		this.globalSettings.themes = paths;
		this.markModified("themes");
		this.save();
	}

	setProjectThemePaths(paths: string[]): void {
		this.updateProjectSettings("themes", (settings) => {
			settings.themes = paths;
		});
	}

	getEnableSkillCommands(): boolean {
		return this.settings.enableSkillCommands ?? SETTINGS_DEFAULTS.enableSkillCommands;
	}

	setEnableSkillCommands(enabled: boolean): void {
		this.globalSettings.enableSkillCommands = enabled;
		this.markModified("enableSkillCommands");
		this.save();
	}

	getThinkingBudgets(): ThinkingBudgetsSettings | undefined {
		return this.settings.thinkingBudgets;
	}

	getTerminalCapabilityOverrides(): Partial<TerminalCapabilities> {
		const terminal = this.settings.terminal;
		const images = terminal?.images;
		return {
			...(images === "kitty" || images === "iterm2" ? { images } : images === false ? { images: null } : {}),
			...(typeof terminal?.trueColor === "boolean" ? { trueColor: terminal.trueColor } : {}),
			...(typeof terminal?.hyperlinks === "boolean" ? { hyperlinks: terminal.hyperlinks } : {}),
		};
	}

	getShowImages(): boolean {
		return this.settings.terminal?.showImages ?? SETTINGS_DEFAULTS.terminal.showImages;
	}

	setShowImages(show: boolean): void {
		if (!this.globalSettings.terminal) {
			this.globalSettings.terminal = {};
		}
		this.globalSettings.terminal.showImages = show;
		this.markModified("terminal", "showImages");
		this.save();
	}

	getImageWidthCells(): number {
		const width = this.settings.terminal?.imageWidthCells;
		if (typeof width !== "number" || !Number.isFinite(width)) {
			return SETTINGS_DEFAULTS.terminal.imageWidthCells;
		}
		return Math.max(1, Math.floor(width));
	}

	setImageWidthCells(width: number): void {
		if (!this.globalSettings.terminal) {
			this.globalSettings.terminal = {};
		}
		this.globalSettings.terminal.imageWidthCells = Math.max(1, Math.floor(width));
		this.markModified("terminal", "imageWidthCells");
		this.save();
	}

	getClearOnShrink(): boolean {
		// Settings takes precedence, then env var, then default false
		if (this.settings.terminal?.clearOnShrink !== undefined) {
			return this.settings.terminal.clearOnShrink;
		}
		if (process.env.OPENZEN_CLEAR_ON_SHRINK === "1") return true;
		return SETTINGS_DEFAULTS.terminal.clearOnShrink;
	}

	setClearOnShrink(enabled: boolean): void {
		if (!this.globalSettings.terminal) {
			this.globalSettings.terminal = {};
		}
		this.globalSettings.terminal.clearOnShrink = enabled;
		this.markModified("terminal", "clearOnShrink");
		this.save();
	}

	getShowTerminalProgress(): boolean {
		return this.settings.terminal?.showTerminalProgress ?? SETTINGS_DEFAULTS.terminal.showTerminalProgress;
	}

	setShowTerminalProgress(enabled: boolean): void {
		if (!this.globalSettings.terminal) {
			this.globalSettings.terminal = {};
		}
		this.globalSettings.terminal.showTerminalProgress = enabled;
		this.markModified("terminal", "showTerminalProgress");
		this.save();
	}

	getTuiMode(): TuiMode {
		return this.settings.tuiMode === "regular" ? "regular" : SETTINGS_DEFAULTS.tuiMode;
	}

	setTuiMode(mode: TuiMode): void {
		this.globalSettings.tuiMode = mode;
		this.markModified("tuiMode");
		this.save();
	}

	getFullscreenExitOutput(): FullscreenExitOutput {
		return this.settings.fullscreenExitOutput === "resume-hint"
			? "resume-hint"
			: SETTINGS_DEFAULTS.fullscreenExitOutput;
	}

	setFullscreenExitOutput(output: FullscreenExitOutput): void {
		this.globalSettings.fullscreenExitOutput = output;
		this.markModified("fullscreenExitOutput");
		this.save();
	}

	getFullscreenScrollbar(): ScrollViewScrollbar {
		const mode = this.settings.fullscreenScrollbar;
		return mode === "always" || mode === "hidden" ? mode : SETTINGS_DEFAULTS.fullscreenScrollbar;
	}

	setFullscreenScrollbar(mode: ScrollViewScrollbar): void {
		this.globalSettings.fullscreenScrollbar = mode;
		this.markModified("fullscreenScrollbar");
		this.save();
	}

	getFullscreenCopyOnSelect(): boolean {
		return this.settings.fullscreenCopyOnSelect ?? SETTINGS_DEFAULTS.fullscreenCopyOnSelect;
	}

	setFullscreenCopyOnSelect(enabled: boolean): void {
		this.globalSettings.fullscreenCopyOnSelect = enabled;
		this.markModified("fullscreenCopyOnSelect");
		this.save();
	}

	getFullscreenWheelScrollLines(): WheelScrollLines {
		const lines = this.settings.fullscreenWheelScrollLines;
		return typeof lines === "number" && Number.isFinite(lines)
			? Math.max(1, Math.min(100, Math.floor(lines)))
			: SETTINGS_DEFAULTS.fullscreenWheelScrollLines;
	}

	setFullscreenWheelScrollLines(lines: WheelScrollLines): void {
		this.globalSettings.fullscreenWheelScrollLines =
			lines === "auto" ? lines : Math.max(1, Math.min(100, Math.floor(lines)));
		this.markModified("fullscreenWheelScrollLines");
		this.save();
	}

	getImageAutoResize(): boolean {
		return this.settings.images?.autoResize ?? SETTINGS_DEFAULTS.images.autoResize;
	}

	setImageAutoResize(enabled: boolean): void {
		if (!this.globalSettings.images) {
			this.globalSettings.images = {};
		}
		this.globalSettings.images.autoResize = enabled;
		this.markModified("images", "autoResize");
		this.save();
	}

	getBlockImages(): boolean {
		return this.settings.images?.blockImages ?? SETTINGS_DEFAULTS.images.blockImages;
	}

	setBlockImages(blocked: boolean): void {
		if (!this.globalSettings.images) {
			this.globalSettings.images = {};
		}
		this.globalSettings.images.blockImages = blocked;
		this.markModified("images", "blockImages");
		this.save();
	}

	getEnabledModels(): string[] | undefined {
		return this.settings.enabledModels;
	}

	/** The resolved `defaultTools` selection, or undefined when no settings layer sets it. */
	getDefaultTools(): string[] | undefined {
		const tools = this.settings.defaultTools;
		if (tools === undefined) return undefined;
		return resolveDefaultTools(Array.isArray(tools) ? tools.filter((tool) => typeof tool === "string") : []);
	}

	setEnabledModels(patterns: string[] | undefined): void {
		this.globalSettings.enabledModels = patterns;
		this.markModified("enabledModels");
		this.save();
	}

	getDoubleEscapeAction(): "fork" | "tree" | "none" {
		return this.settings.doubleEscapeAction ?? SETTINGS_DEFAULTS.doubleEscapeAction;
	}

	setDoubleEscapeAction(action: "fork" | "tree" | "none"): void {
		this.globalSettings.doubleEscapeAction = action;
		this.markModified("doubleEscapeAction");
		this.save();
	}

	getTreeFilterMode(): "default" | "no-tools" | "user-only" | "labeled-only" | "all" {
		const mode = this.settings.treeFilterMode;
		const valid = ["default", "no-tools", "user-only", "labeled-only", "all"];
		return mode && valid.includes(mode) ? mode : SETTINGS_DEFAULTS.treeFilterMode;
	}

	setTreeFilterMode(mode: "default" | "no-tools" | "user-only" | "labeled-only" | "all"): void {
		this.globalSettings.treeFilterMode = mode;
		this.markModified("treeFilterMode");
		this.save();
	}

	getShowHardwareCursor(): boolean {
		return this.settings.showHardwareCursor ?? process.env.OPENZEN_HARDWARE_CURSOR === "1";
	}

	setShowHardwareCursor(enabled: boolean): void {
		this.globalSettings.showHardwareCursor = enabled;
		this.markModified("showHardwareCursor");
		this.save();
	}

	getEditorPaddingX(): number {
		return this.settings.editorPaddingX ?? SETTINGS_DEFAULTS.editorPaddingX;
	}

	setEditorPaddingX(padding: number): void {
		this.globalSettings.editorPaddingX = Math.max(0, Math.min(3, Math.floor(padding)));
		this.markModified("editorPaddingX");
		this.save();
	}

	getOutputPad(): 0 | 1 {
		return this.settings.outputPad === 0 ? 0 : SETTINGS_DEFAULTS.outputPad;
	}

	setOutputPad(padding: 0 | 1): void {
		this.globalSettings.outputPad = padding;
		this.markModified("outputPad");
		this.save();
	}

	getAutocompleteMaxVisible(): number {
		return this.settings.autocompleteMaxVisible ?? SETTINGS_DEFAULTS.autocompleteMaxVisible;
	}

	setAutocompleteMaxVisible(maxVisible: number): void {
		this.globalSettings.autocompleteMaxVisible = Math.max(3, Math.min(20, Math.floor(maxVisible)));
		this.markModified("autocompleteMaxVisible");
		this.save();
	}

	getCodeBlockIndent(): string {
		return this.settings.markdown?.codeBlockIndent ?? SETTINGS_DEFAULTS.markdown.codeBlockIndent;
	}

	getMermaidRenderingMode(): MermaidRenderingMode {
		const mode = this.settings.markdown?.mermaid;
		return mode === "off" || mode === "final" ? mode : SETTINGS_DEFAULTS.markdown.mermaid;
	}

	setMermaidRenderingMode(mode: MermaidRenderingMode): void {
		this.globalSettings.markdown ??= {};
		this.globalSettings.markdown.mermaid = mode;
		this.markModified("markdown", "mermaid");
		this.save();
	}

	getWarnings(): WarningSettings {
		return { ...(this.settings.warnings ?? {}) };
	}

	setWarnings(warnings: WarningSettings): void {
		this.globalSettings.warnings = { ...warnings };
		this.markModified("warnings");
		this.save();
	}

	/** Which transcript notices to show, with defaults filled in. */
	getNotices(): Required<NoticeSettings> {
		return { ...SETTINGS_DEFAULTS.notices, ...this.settings.notices };
	}

	/** Show or hide one transcript notice. Writes only that key, so the other notices keep following their defaults. */
	setNotice(key: keyof NoticeSettings, shown: boolean): void {
		this.globalSettings.notices = { ...this.globalSettings.notices, [key]: shown };
		this.markModified("notices", key);
		this.save();
	}
}
