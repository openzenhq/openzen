import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsManager, type SettingsStorage } from "../src/core/settings-manager.ts";
import { CURRENT_SETTINGS_VERSION } from "../src/core/settings-schema.ts";

const temporaryDirectories: string[] = [];

function createDirectories(): { agentDir: string; projectDir: string; globalPath: string; projectPath: string } {
	const root = mkdtempSync(join(tmpdir(), "openzen-settings-migration-"));
	temporaryDirectories.push(root);
	const agentDir = join(root, "agent");
	const projectDir = join(root, "project");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(join(projectDir, ".openzen"), { recursive: true });
	return {
		agentDir,
		projectDir,
		globalPath: join(agentDir, "settings.json"),
		projectPath: join(projectDir, ".openzen", "settings.json"),
	};
}

function readJson(path: string): Record<string, unknown> {
	return JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
}

/** Pin the mtime so a later load that rewrites the file is observable even within one clock tick. */
function pinMtime(path: string): void {
	utimesSync(path, 1_000, 1_000);
}

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

describe("per-layer settings migration", () => {
	it("migrates a legacy global file, writes the current version, and keeps one .bak", () => {
		const { agentDir, projectDir, globalPath } = createDirectories();
		const legacy = JSON.stringify({
			queueMode: "all",
			theme: "dark",
			extensionSetting: { enabled: true },
			approvalMode: "write",
			tools: { approval: { bash: "deny" } },
		});
		writeFileSync(globalPath, legacy);

		const manager = SettingsManager.create(projectDir, agentDir);

		const migrated = readJson(globalPath);
		expect(migrated.schemaVersion).toBe(CURRENT_SETTINGS_VERSION);
		expect(migrated.steeringMode).toBe("all");
		expect(migrated.queueMode).toBeUndefined();
		expect(migrated.theme).toBe("dark");
		expect(migrated.extensionSetting).toEqual({ enabled: true });
		expect(migrated.approvalMode).toBe("write");
		expect(migrated.tools).toEqual({ approval: { bash: "deny" } });

		// The backup holds the exact pre-migration bytes.
		expect(readFileSync(`${globalPath}.bak`, "utf-8")).toBe(legacy);

		expect(manager.getSteeringMode()).toBe("all");
		expect(manager.getSettings()).not.toHaveProperty("schemaVersion");
		expect(manager.getApprovalRules()).toEqual({ bash: "deny" });
	});

	it("does not write anything on the second load", () => {
		const { agentDir, projectDir, globalPath } = createDirectories();
		writeFileSync(globalPath, JSON.stringify({ theme: "dark" }));

		SettingsManager.create(projectDir, agentDir);
		const firstBytes = readFileSync(globalPath, "utf-8");
		pinMtime(globalPath);
		const pinnedMtime = statSync(globalPath).mtimeMs;

		SettingsManager.create(projectDir, agentDir);

		expect(readFileSync(globalPath, "utf-8")).toBe(firstBytes);
		expect(statSync(globalPath).mtimeMs).toBe(pinnedMtime);
		// Still exactly one backup; a second migration would rotate or duplicate it.
		expect(readdirSync(agentDir).filter((name) => name === "settings.json.bak")).toHaveLength(1);
	});

	it("migrates global and project layers independently", () => {
		const { agentDir, projectDir, globalPath, projectPath } = createDirectories();
		const globalBytes = JSON.stringify({ schemaVersion: CURRENT_SETTINGS_VERSION, theme: "global" });
		const projectLegacy = JSON.stringify({ theme: "project", compaction: { keepRecentTokens: 5 } });
		writeFileSync(globalPath, globalBytes);
		writeFileSync(projectPath, projectLegacy);
		pinMtime(globalPath);
		const pinnedGlobalMtime = statSync(globalPath).mtimeMs;

		const manager = SettingsManager.create(projectDir, agentDir);

		// The current global file is not rewritten and gets no backup.
		expect(readFileSync(globalPath, "utf-8")).toBe(globalBytes);
		expect(statSync(globalPath).mtimeMs).toBe(pinnedGlobalMtime);
		expect(existsSync(`${globalPath}.bak`)).toBe(false);

		// The legacy project file is migrated on its own.
		const projectMigrated = readJson(projectPath);
		expect(projectMigrated.schemaVersion).toBe(CURRENT_SETTINGS_VERSION);
		expect(projectMigrated.theme).toBe("project");
		expect(projectMigrated.compaction).toEqual({ keepRecentTokens: 5 });
		expect(readFileSync(`${projectPath}.bak`, "utf-8")).toBe(projectLegacy);

		// The merged runtime view still lets the project override the global value.
		expect(manager.getTheme()).toBe("project");
	});

	it("keeps one layer working when the other layer cannot be parsed", () => {
		const { agentDir, projectDir, globalPath, projectPath } = createDirectories();
		writeFileSync(globalPath, "{ invalid json");
		writeFileSync(projectPath, JSON.stringify({ theme: "project" }));

		const manager = SettingsManager.create(projectDir, agentDir);

		expect(manager.getTheme()).toBe("project");
		expect(readJson(projectPath).schemaVersion).toBe(CURRENT_SETTINGS_VERSION);
		const broken = readdirSync(agentDir).find((name) => name.startsWith("settings.json.broken-"));
		expect(broken).toBeDefined();
		expect(manager.drainErrors()).toHaveLength(1);
	});

	it("leaves a newer global file read-only and refuses to rewrite it", async () => {
		const { agentDir, projectDir, globalPath } = createDirectories();
		const future = JSON.stringify({ schemaVersion: CURRENT_SETTINGS_VERSION + 1, theme: "future" });
		writeFileSync(globalPath, future);
		pinMtime(globalPath);
		const pinnedMtime = statSync(globalPath).mtimeMs;

		const manager = SettingsManager.create(projectDir, agentDir);
		expect(manager.getTheme()).toBe("future");
		expect(
			manager
				.drainWarnings()
				.map((warning) => warning.message)
				.join("\n"),
		).toContain("newer");

		manager.setTheme("light");
		await manager.flush();

		expect(readFileSync(globalPath, "utf-8")).toBe(future);
		expect(statSync(globalPath).mtimeMs).toBe(pinnedMtime);
		expect(existsSync(`${globalPath}.bak`)).toBe(false);
		expect(manager.getTheme()).toBe("light");
	});

	it("leaves the file unchanged when the migration backup cannot be written", async () => {
		const { agentDir, projectDir, globalPath } = createDirectories();
		const legacy = JSON.stringify({ queueMode: "all", theme: "dark" });
		writeFileSync(globalPath, legacy);
		// A directory at the backup path makes copyFileSync fail.
		mkdirSync(`${globalPath}.bak`);

		const manager = SettingsManager.create(projectDir, agentDir);

		expect(readFileSync(globalPath, "utf-8")).toBe(legacy);
		expect(
			manager
				.drainWarnings()
				.map((warning) => warning.message)
				.join("\n"),
		).toContain("Failed to back up");

		manager.setTheme("light");
		await manager.flush();

		// The save path retries the same backup and refuses to overwrite the only copy.
		expect(readFileSync(globalPath, "utf-8")).toBe(legacy);
		expect(
			manager
				.drainErrors()
				.map((error) => error.error.message)
				.join("\n"),
		).toContain("Failed to back up");
	});

	it("migrates storage without a file path without inventing a backup file", () => {
		let content = JSON.stringify({ theme: "dark" });
		const storage: SettingsStorage = {
			withLock(_scope, fn) {
				const next = fn(content);
				if (next !== undefined) content = next;
			},
		};

		const manager = SettingsManager.fromStorage(storage);

		expect(manager.getTheme()).toBe("dark");
		expect(JSON.parse(content).schemaVersion).toBe(CURRENT_SETTINGS_VERSION);
		expect(manager.drainWarnings()).toEqual([]);
		expect(existsSync(join(process.cwd(), "global.bak"))).toBe(false);
	});

	it("uses the disk settings when a concurrent writer wins the migration lock", async () => {
		let content = JSON.stringify({ theme: "old", defaultModel: "old-model" });
		let reads = 0;
		const storage: SettingsStorage = {
			withLock(_scope, fn) {
				reads += 1;
				if (reads === 2) {
					// The migration lock re-reads the file after another process migrated and updated it.
					content = JSON.stringify({
						schemaVersion: CURRENT_SETTINGS_VERSION,
						theme: "concurrent",
						defaultModel: "new-model",
					});
				}
				const next = fn(content);
				if (next !== undefined) content = next;
			},
		};

		const manager = SettingsManager.fromStorage(storage, { projectTrusted: false });

		// The in-memory view and the generation baseline must describe the bytes now on disk.
		expect(manager.getTheme()).toBe("concurrent");
		expect(manager.getDefaultModel()).toBe("new-model");

		manager.setDefaultThinkingLevel("high");
		await manager.flush();

		expect(manager.drainErrors()).toEqual([]);
		expect(JSON.parse(content)).toMatchObject({
			schemaVersion: CURRENT_SETTINGS_VERSION,
			theme: "concurrent",
			defaultModel: "new-model",
			defaultThinkingLevel: "high",
		});
	});

	it("adopts a newer file that wins the migration lock as read-only", async () => {
		let content = JSON.stringify({ theme: "old" });
		let reads = 0;
		const storage: SettingsStorage = {
			withLock(_scope, fn) {
				reads += 1;
				if (reads === 2) {
					content = JSON.stringify({ schemaVersion: CURRENT_SETTINGS_VERSION + 1, theme: "future" });
				}
				const next = fn(content);
				if (next !== undefined) content = next;
			},
		};

		const manager = SettingsManager.fromStorage(storage, { projectTrusted: false });

		expect(manager.getTheme()).toBe("future");
		expect(
			manager
				.drainWarnings()
				.map((warning) => warning.message)
				.join("\n"),
		).toContain("newer");

		manager.setTheme("light");
		await manager.flush();

		expect(JSON.parse(content)).toEqual({ schemaVersion: CURRENT_SETTINGS_VERSION + 1, theme: "future" });
	});

	it("does not create a settings file just by loading when none exists", () => {
		const { agentDir, projectDir, globalPath, projectPath } = createDirectories();

		SettingsManager.create(projectDir, agentDir);

		expect(existsSync(globalPath)).toBe(false);
		expect(existsSync(projectPath)).toBe(false);
		expect(existsSync(join(agentDir, "settings.json.bak"))).toBe(false);
	});
});
