import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import lockfile from "proper-lockfile";
import { afterEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { CURRENT_SETTINGS_VERSION } from "../src/core/settings-schema.ts";
import { type MigrationDefinition, runMigrations } from "../src/migrations.ts";

const temporaryDirectories: string[] = [];

function createAgentDir(): { root: string; agentDir: string; cwd: string } {
	const root = mkdtempSync(join(tmpdir(), "openzen-migration-ledger-"));
	temporaryDirectories.push(root);
	const agentDir = join(root, "agent");
	const cwd = join(root, "project");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	return { root, agentDir, cwd };
}

/** Every path and byte under a directory, including marker files. */
function snapshot(directory: string): Map<string, string> {
	const files = new Map<string, string>();
	if (!existsSync(directory)) return files;
	const walk = (current: string): void => {
		for (const name of readdirSync(current)) {
			const path = join(current, name);
			const stats = statSync(path);
			if (stats.isDirectory()) {
				files.set(`${relative(directory, path)}/`, "<dir>");
				walk(path);
			} else {
				files.set(relative(directory, path), readFileSync(path, "base64"));
			}
		}
	};
	walk(directory);
	return files;
}

function markerFiles(agentDir: string): string[] {
	const directory = join(agentDir, "migrations");
	return existsSync(directory) ? readdirSync(directory).filter((name) => name.endsWith(".json")) : [];
}

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

describe("startup migration ledger", () => {
	it("runs a real migration once and leaves every byte identical on later runs", () => {
		const { agentDir, cwd } = createAgentDir();
		const keybindings = join(agentDir, "keybindings.json");
		const legacy = `${JSON.stringify({ cursorUp: ["up", "ctrl+p"] }, null, 2)}\n`;
		writeFileSync(keybindings, legacy);

		const first = runMigrations(cwd, { agentDir });
		const afterFirst = snapshot(agentDir);
		expect(first.applied.length).toBeGreaterThan(0);
		expect(JSON.parse(readFileSync(keybindings, "utf-8"))).toEqual({ "tui.editor.cursorUp": ["up", "ctrl+p"] });
		expect(readFileSync(`${keybindings}.bak`, "utf-8")).toBe(legacy);
		expect(markerFiles(agentDir).length).toBeGreaterThan(0);

		const second = runMigrations(cwd, { agentDir });
		expect(second.applied).toEqual([]);
		expect(snapshot(agentDir)).toEqual(afterFirst);
	});

	it("creates no files when no migration applies", () => {
		const { agentDir, cwd } = createAgentDir();
		writeFileSync(join(agentDir, "models.json"), "{}");
		const before = snapshot(agentDir);

		const result = runMigrations(cwd, { agentDir });

		expect(result.applied).toEqual([]);
		expect(snapshot(agentDir)).toEqual(before);
		expect(existsSync(join(agentDir, ".migrations.lock"))).toBe(false);
	});

	it("does not write a marker when a migration fails", () => {
		const { agentDir, cwd } = createAgentDir();
		const target = join(agentDir, "data.txt");
		writeFileSync(target, "original");
		const failing: MigrationDefinition = {
			id: "test-failure",
			targets: () => [target],
			shouldRun: () => true,
			backup: (path) => {
				copyFileSync(path, `${path}.bak`);
				return `${path}.bak`;
			},
			run: () => {
				throw new Error("boom");
			},
		};

		const result = runMigrations(cwd, { agentDir, migrations: [failing] });

		expect(result.warnings.join("\n")).toContain("boom");
		expect(readFileSync(target, "utf-8")).toBe("original");
		expect(markerFiles(agentDir)).toEqual([]);
	});

	it("records the backup path and only marks a target after a successful run", () => {
		const { agentDir, cwd } = createAgentDir();
		const target = join(agentDir, "data.txt");
		writeFileSync(target, "original");
		const rewriting: MigrationDefinition = {
			id: "test-rewrite",
			targets: () => [target],
			shouldRun: () => true,
			backup: (path) => {
				copyFileSync(path, `${path}.bak`);
				return `${path}.bak`;
			},
			run: (path) => {
				writeFileSync(path, "migrated");
			},
		};

		const result = runMigrations(cwd, { agentDir, migrations: [rewriting] });

		expect(result.applied).toEqual([`test-rewrite:${target}`]);
		expect(readFileSync(target, "utf-8")).toBe("migrated");
		expect(readFileSync(`${target}.bak`, "utf-8")).toBe("original");
		const markers = markerFiles(agentDir);
		expect(markers).toHaveLength(1);
		const marker = JSON.parse(readFileSync(join(agentDir, "migrations", markers[0]), "utf-8")) as {
			id: string;
			target: string;
			backupPath: string;
		};
		expect(marker).toMatchObject({ id: "test-rewrite", target, backupPath: `${target}.bak` });
	});

	it("waits for the agent-dir lock and reports rather than running concurrently", () => {
		const { agentDir, cwd } = createAgentDir();
		const target = join(agentDir, "data.txt");
		writeFileSync(target, "original");
		const migration: MigrationDefinition = {
			id: "test-lock",
			targets: () => [target],
			shouldRun: () => true,
			run: (path) => {
				writeFileSync(path, "migrated");
			},
		};

		const release = lockfile.lockSync(join(agentDir, ".migrations"), { realpath: false });
		try {
			const result = runMigrations(cwd, { agentDir, migrations: [migration] });
			expect(result.warnings.join("\n")).toContain("lock");
			expect(readFileSync(target, "utf-8")).toBe("original");
			expect(markerFiles(agentDir)).toEqual([]);
		} finally {
			release();
		}

		const retried = runMigrations(cwd, { agentDir, migrations: [migration] });
		expect(retried.applied).toEqual([`test-lock:${target}`]);
		expect(readFileSync(target, "utf-8")).toBe("migrated");
		expect(markerFiles(agentDir)).toHaveLength(1);
	});

	it("runs recovery before the shouldRun predicate", () => {
		const { agentDir, cwd } = createAgentDir();
		const flag = join(agentDir, "recovery-needed");
		const target = join(agentDir, "data.txt");
		writeFileSync(flag, "recover me");
		writeFileSync(target, "original");
		const calls: string[] = [];
		const migration: MigrationDefinition = {
			id: "test-recovery",
			recover: () => {
				calls.push("recover");
				rmSync(flag, { force: true });
			},
			targets: () => [target],
			shouldRun: () => {
				calls.push("shouldRun");
				return existsSync(flag);
			},
			run: () => {
				calls.push("run");
			},
		};

		const result = runMigrations(cwd, { agentDir, migrations: [migration] });

		expect(calls).toEqual(["recover", "shouldRun"]);
		expect(result.applied).toEqual([]);
		expect(markerFiles(agentDir)).toEqual([]);
		expect(existsSync(flag)).toBe(false);
	});

	it("migrates oauth credentials through the ledger exactly once", () => {
		const { agentDir, cwd } = createAgentDir();
		writeFileSync(
			join(agentDir, "oauth.json"),
			JSON.stringify({ anthropic: { access: "a", refresh: "r", expires: 1 } }),
		);

		const first = runMigrations(cwd, { agentDir });
		const auth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf-8")) as Record<string, { type: string }>;
		expect(first.migratedAuthProviders).toEqual(["anthropic"]);
		expect(auth.anthropic?.type).toBe("oauth");
		expect(existsSync(join(agentDir, "oauth.json"))).toBe(false);
		expect(existsSync(join(agentDir, "oauth.json.migrated"))).toBe(true);
		expect(readFileSync(join(agentDir, "oauth.json.bak"), "utf-8")).toContain("anthropic");

		const afterFirst = snapshot(agentDir);
		const second = runMigrations(cwd, { agentDir });
		expect(second.migratedAuthProviders).toEqual([]);
		expect(snapshot(agentDir)).toEqual(afterFirst);
	});

	it("does not rewrite a settings file with a newer schemaVersion", () => {
		const { agentDir, cwd } = createAgentDir();
		const settingsPath = join(agentDir, "settings.json");
		const original = `${JSON.stringify(
			{ schemaVersion: CURRENT_SETTINGS_VERSION + 1, apiKeys: { openai: "test-key" }, theme: "future" },
			null,
			2,
		)}\n`;
		writeFileSync(settingsPath, original);

		const result = runMigrations(cwd, { agentDir });

		expect(readFileSync(settingsPath, "utf-8")).toBe(original);
		expect(existsSync(join(agentDir, "auth.json"))).toBe(false);
		expect(result.applied).toEqual([]);
		expect(markerFiles(agentDir)).toEqual([]);
	});

	it("waits for the settings lock instead of writing through it", () => {
		const { agentDir, cwd } = createAgentDir();
		const settingsPath = join(agentDir, "settings.json");
		const original = `${JSON.stringify({ apiKeys: { openai: "test-key" }, theme: "dark" }, null, 2)}\n`;
		writeFileSync(settingsPath, original);
		const release = lockfile.lockSync(settingsPath, { realpath: false });
		try {
			const result = runMigrations(cwd, { agentDir });
			expect(result.applied).toEqual([]);
			expect(result.warnings.join("\n")).toMatch(/lock/i);
			expect(readFileSync(settingsPath, "utf-8")).toBe(original);
			expect(existsSync(join(agentDir, "auth.json"))).toBe(false);
			expect(markerFiles(agentDir)).toEqual([]);
		} finally {
			release();
		}
	});

	it("does not overwrite auth while another process holds its lock", () => {
		const { agentDir, cwd } = createAgentDir();
		const settingsPath = join(agentDir, "settings.json");
		const authPath = join(agentDir, "auth.json");
		const originalSettings = `${JSON.stringify({ apiKeys: { openai: "test-key" }, theme: "dark" }, null, 2)}\n`;
		const originalAuth = `${JSON.stringify({ anthropic: { type: "api_key", key: "existing" } }, null, 2)}\n`;
		writeFileSync(settingsPath, originalSettings);
		writeFileSync(authPath, originalAuth);
		const release = lockfile.lockSync(authPath, { realpath: false });
		try {
			const result = runMigrations(cwd, { agentDir });
			expect(result.applied).toEqual([]);
			expect(result.warnings.join("\n")).toMatch(/lock/i);
			expect(readFileSync(authPath, "utf-8")).toBe(originalAuth);
			expect(readFileSync(settingsPath, "utf-8")).toBe(originalSettings);
			expect(markerFiles(agentDir)).toEqual([]);
		} finally {
			release();
		}
	});

	it("keeps the ledger backup after the settings manager migrates the envelope", () => {
		const { agentDir, cwd } = createAgentDir();
		const settingsPath = join(agentDir, "settings.json");
		const original = `${JSON.stringify({ apiKeys: { openai: "test-key" }, theme: "dark" }, null, 2)}\n`;
		writeFileSync(settingsPath, original);

		runMigrations(cwd, { agentDir });
		const markers = markerFiles(agentDir);
		expect(markers).toHaveLength(1);
		const marker = JSON.parse(readFileSync(join(agentDir, "migrations", markers[0]), "utf-8")) as {
			backupPath: string | null;
		};
		if (!marker.backupPath) throw new Error("expected a recorded backup");
		expect(marker.backupPath).not.toBe(`${settingsPath}.bak`);
		expect(readFileSync(marker.backupPath, "utf-8")).toBe(original);

		SettingsManager.create(cwd, agentDir);

		expect(readFileSync(marker.backupPath, "utf-8")).toBe(original);
		expect(existsSync(`${settingsPath}.bak`)).toBe(true);
	});

	it("migrates apiKeys from a current-version settings file and preserves the version", () => {
		const { agentDir, cwd } = createAgentDir();
		const settingsPath = join(agentDir, "settings.json");
		writeFileSync(
			settingsPath,
			`${JSON.stringify(
				{ schemaVersion: CURRENT_SETTINGS_VERSION, apiKeys: { openai: "test-key" }, theme: "dark" },
				null,
				2,
			)}\n`,
		);

		const result = runMigrations(cwd, { agentDir });

		expect(result.applied).toContain(`settings-api-keys-to-auth-json-v1:${settingsPath}`);
		expect(JSON.parse(readFileSync(settingsPath, "utf-8"))).toEqual({
			schemaVersion: CURRENT_SETTINGS_VERSION,
			theme: "dark",
		});
		expect(JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf-8"))).toEqual({
			openai: { type: "api_key", key: "test-key" },
		});
	});

	it("keeps the legacy migrateAuthToAuthJson entry point working", () => {
		const { agentDir } = createAgentDir();
		const previous = process.env[ENV_AGENT_DIR];
		process.env[ENV_AGENT_DIR] = agentDir;
		try {
			writeFileSync(join(agentDir, "oauth.json"), JSON.stringify({ openai: { access: "a", refresh: "r" } }));
			const providers = runMigrations(agentDir, { agentDir }).migratedAuthProviders;
			expect(providers).toEqual(["openai"]);
		} finally {
			if (previous === undefined) delete process.env[ENV_AGENT_DIR];
			else process.env[ENV_AGENT_DIR] = previous;
		}
	});
});
