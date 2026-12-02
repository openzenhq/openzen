import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseSettingsFile, validateSettingsValues } from "../src/core/config-validation.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { CURRENT_SETTINGS_VERSION } from "../src/core/settings-schema.ts";

const temporaryDirectories: string[] = [];

function createDirectories(): { agentDir: string; projectDir: string; settingsPath: string } {
	const root = mkdtempSync(join(tmpdir(), "openzen-config-validation-"));
	temporaryDirectories.push(root);
	const agentDir = join(root, "agent");
	const projectDir = join(root, "project");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(projectDir, { recursive: true });
	return { agentDir, projectDir, settingsPath: join(agentDir, "settings.json") };
}

function readJson(path: string): Record<string, unknown> {
	return JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
}

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

describe("settings validation", () => {
	it("keeps unknown top-level and nested keys and warns with file and dotted path", async () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(
			settingsPath,
			JSON.stringify({
				theme: "dark",
				extensionSetting: { enabled: true },
				compaction: { keepRecentTokens: 5, customCompaction: true },
			}),
		);

		const manager = SettingsManager.create(projectDir, agentDir);

		expect(manager.getSettings()).toMatchObject({
			theme: "dark",
			extensionSetting: { enabled: true },
			compaction: { keepRecentTokens: 5, customCompaction: true },
		});
		const warnings = manager.drainWarnings().map((warning) => warning.message);
		expect(warnings.join("\n")).toContain(settingsPath);
		expect(warnings.join("\n")).toContain('"extensionSetting"');
		expect(warnings.join("\n")).toContain('"compaction.customCompaction"');

		manager.setTheme("light");
		await manager.flush();

		const saved = readJson(settingsPath);
		expect(saved.extensionSetting).toEqual({ enabled: true });
		expect(saved.compaction).toEqual({ keepRecentTokens: 5, customCompaction: true });
	});

	it("prunes only the smallest invalid known leaf and keeps valid siblings", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(
			settingsPath,
			JSON.stringify({
				theme: "dark",
				compaction: { reserveTokens: -1, keepRecentTokens: 5 },
				terminal: { showImages: "yes", imageWidthCells: 80 },
			}),
		);

		const manager = SettingsManager.create(projectDir, agentDir);

		expect(manager.getSettings().compaction).toEqual({ keepRecentTokens: 5 });
		expect(manager.getSettings().terminal).toEqual({ imageWidthCells: 80 });
		expect(manager.getSettings().theme).toBe("dark");
		// The accessor falls back to the default instead of throwing on the user's file.
		expect(manager.getCompactionReserveTokens()).toBe(16384);

		const warnings = manager.drainWarnings().map((warning) => warning.message);
		expect(warnings.join("\n")).toContain('"compaction.reserveTokens"');
		expect(warnings.join("\n")).toContain('"terminal.showImages"');
		expect(warnings.join("\n")).not.toContain("-1");
		expect(warnings.join("\n")).not.toContain("yes");
	});

	it("prunes an invalid whole object without touching sibling settings", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(settingsPath, JSON.stringify({ compaction: "bad", theme: "dark" }));

		const manager = SettingsManager.create(projectDir, agentDir);

		expect(manager.getSettings().compaction).toBeUndefined();
		expect(manager.getTheme()).toBe("dark");
		expect(
			manager
				.drainWarnings()
				.map((warning) => warning.message)
				.join("\n"),
		).toContain('"compaction"');
	});

	it("prunes an invalid record entry and keeps the other rules", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(
			settingsPath,
			JSON.stringify({ tools: { approval: { bash: "bogus", read: "allow", zed: "deny" } } }),
		);

		const manager = SettingsManager.create(projectDir, agentDir);

		expect(manager.getSettings().tools).toEqual({ approval: { read: "allow", zed: "deny" } });
		expect(
			manager
				.drainWarnings()
				.map((warning) => warning.message)
				.join("\n"),
		).toContain('"tools.approval.bash"');
	});

	it("prunes invalid leaves inside record maps keyed by provider/model", () => {
		const result = validateSettingsValues({
			compaction: {
				modelOverrides: {
					"provider/model": { reserveTokens: -1, keepRecentTokens: 5 },
					"other/model": "bad",
				},
			},
		});

		expect(result.settings).toEqual({
			compaction: { modelOverrides: { "provider/model": { keepRecentTokens: 5 } } },
		});
		expect(result.pruned.sort()).toEqual([
			"compaction.modelOverrides.other/model",
			"compaction.modelOverrides.provider/model.reserveTokens",
		]);
	});

	it("reports unknown keys inside record-map values without removing them", () => {
		const result = validateSettingsValues({
			compaction: {
				modelOverrides: {
					"provider/model": { reserveToken: 5, keepRecentTokens: 7 },
				},
			},
		});

		expect(result.settings).toEqual({
			compaction: { modelOverrides: { "provider/model": { reserveToken: 5, keepRecentTokens: 7 } } },
		});
		expect(result.issues).toContainEqual({
			kind: "unknown-key",
			path: "compaction.modelOverrides.provider/model.reserveToken",
		});
		expect(result.pruned).toEqual([]);
	});

	it("prunes an invalid array element without shifting the remaining values", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(settingsPath, JSON.stringify({ enabledModels: ["one", 2, "three"] }));

		const manager = SettingsManager.create(projectDir, agentDir);

		expect(manager.getSettings().enabledModels).toEqual(["one", "three"]);
		expect(
			manager
				.drainWarnings()
				.map((warning) => warning.message)
				.join("\n"),
		).toContain('"enabledModels.1"');
	});

	it("does not scan user-defined objects inside arrays for unknown keys", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(
			settingsPath,
			JSON.stringify({ packages: [{ source: "npm:test", extensionSetting: { enabled: true } }] }),
		);

		const manager = SettingsManager.create(projectDir, agentDir);

		expect(manager.getPackages()).toEqual([{ source: "npm:test", extensionSetting: { enabled: true } }]);
		expect(manager.drainWarnings()).toEqual([]);
	});

	it("treats an invalid schemaVersion as a prunable leaf and migrates the file", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(settingsPath, JSON.stringify({ schemaVersion: "one", theme: "dark" }));

		const manager = SettingsManager.create(projectDir, agentDir);

		expect(manager.getTheme()).toBe("dark");
		expect(manager.getSettings()).not.toHaveProperty("schemaVersion");
		expect(
			manager
				.drainWarnings()
				.map((warning) => warning.message)
				.join("\n"),
		).toContain('"schemaVersion"');
		expect(readJson(settingsPath).schemaVersion).toBe(CURRENT_SETTINGS_VERSION);
	});

	it("does not leak setting values in warnings or parse errors", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(
			settingsPath,
			JSON.stringify({
				httpProxy: "http://user:super-secret@proxy.example",
				compaction: { reserveTokens: -1 },
			}),
		);

		const manager = SettingsManager.create(projectDir, agentDir);
		const warnings = manager
			.drainWarnings()
			.map((warning) => warning.message)
			.join("\n");
		expect(warnings).not.toContain("super-secret");
		expect(warnings).not.toContain("http://user");
		expect(warnings).toContain('"compaction.reserveTokens"');

		writeFileSync(settingsPath, '{"apiKey":"sk-super-secret"');
		const broken = SettingsManager.create(projectDir, agentDir);
		const errors = broken
			.drainErrors()
			.map((error) => error.error.message)
			.join("\n");
		expect(errors).not.toContain("sk-super-secret");
		expect(errors).toContain(settingsPath);
	});

	it("reports no issues for a valid current-version file", () => {
		const { agentDir, projectDir, settingsPath } = createDirectories();
		writeFileSync(
			settingsPath,
			JSON.stringify({ schemaVersion: CURRENT_SETTINGS_VERSION, theme: "dark", compaction: { enabled: true } }),
		);

		const manager = SettingsManager.create(projectDir, agentDir);

		expect(manager.drainWarnings()).toEqual([]);
		expect(manager.drainErrors()).toEqual([]);
	});

	it("returns envelope issues from the shared parser", () => {
		const parsed = parseSettingsFile(JSON.stringify({ schemaVersion: 0, theme: "dark", unknownKey: 1 }));
		expect(parsed.schemaVersion).toBeUndefined();
		expect(parsed.settings).toEqual({ theme: "dark", unknownKey: 1 });
		expect(parsed.issues).toEqual([{ kind: "invalid-value", path: "schemaVersion" }]);
	});

	it("keeps unknown keys while validating values directly", () => {
		const result = validateSettingsValues({
			extensionSetting: { enabled: true },
			compaction: { enabled: true, reserveTokens: -1 },
		});

		expect(result.settings).toEqual({
			extensionSetting: { enabled: true },
			compaction: { enabled: true },
		});
		expect(result.pruned).toEqual(["compaction.reserveTokens"]);
		expect(result.issues.map((issue) => issue.path).sort()).toEqual(["compaction.reserveTokens", "extensionSetting"]);
	});
});
