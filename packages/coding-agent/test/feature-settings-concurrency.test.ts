import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIG_DIR_NAME } from "../src/config.ts";
import { defineFeatureSettings, setFeatureSettingsDefinitionsForTests } from "../src/core/feature-settings.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

const alphaSettings = defineFeatureSettings({
	namespace: "alpha",
	version: 1,
	schema: Type.Object({ value: Type.Optional(Type.Number()) }),
	defaults: { value: 0 },
	migrations: [],
});

const betaSettings = defineFeatureSettings({
	namespace: "beta",
	version: 1,
	schema: Type.Object({ value: Type.Optional(Type.Number()) }),
	defaults: { value: 0 },
	migrations: [],
});

const tempDirs: string[] = [];
let restoreDefinitions: () => void;

beforeEach(() => {
	restoreDefinitions = setFeatureSettingsDefinitionsForTests({
		alpha: alphaSettings,
		beta: betaSettings,
	});
});

afterEach(() => {
	restoreDefinitions();
	for (const directory of tempDirs.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

function tempDir(): string {
	const directory = mkdtempSync(join(tmpdir(), "openzen-feature-settings-concurrency-"));
	tempDirs.push(directory);
	return directory;
}

describe("feature settings concurrency", () => {
	it("persists writes to different feature namespaces", async () => {
		const directory = tempDir();
		const first = SettingsManager.create(directory, directory);
		const second = SettingsManager.create(directory, directory);

		expect(await first.setFeatureSettings(alphaSettings, { value: 1 })).toEqual({ kind: "saved" });
		expect(await second.setFeatureSettings(betaSettings, { value: 2 })).toEqual({ kind: "saved" });

		const written = JSON.parse(readFileSync(join(directory, "settings.json"), "utf8"));
		expect(written.features).toEqual({ alpha: { value: 1 }, beta: { value: 2 } });
	});

	it("reports a conflict when two managers write the same feature", async () => {
		const directory = tempDir();
		writeFileSync(
			join(directory, "settings.json"),
			`${JSON.stringify({ schemaVersion: 2, features: { alpha: { value: 1 } } })}\n`,
		);
		const first = SettingsManager.create(directory, directory);
		const second = SettingsManager.create(directory, directory);

		expect(await first.setFeatureSettings(alphaSettings, { value: 2 })).toEqual({ kind: "saved" });
		const conflict = await second.setFeatureSettings(alphaSettings, { value: 3 });

		expect(conflict).toEqual({ kind: "conflict", namespace: "alpha" });
		const written = JSON.parse(readFileSync(join(directory, "settings.json"), "utf8"));
		expect(written.features).toEqual({ alpha: { value: 2 } });
		expect(second.getFeatureSettings(alphaSettings)).toEqual({ value: 2 });
	});

	it("keeps namespace isolation when writes overlap on one manager", async () => {
		const directory = tempDir();
		writeFileSync(
			join(directory, "settings.json"),
			`${JSON.stringify({ schemaVersion: 2, features: { alpha: { value: 1 } } })}\n`,
		);
		const writer = SettingsManager.create(directory, directory);
		const external = SettingsManager.create(directory, directory);
		expect(await external.setFeatureSettings(alphaSettings, { value: 2 })).toEqual({ kind: "saved" });

		const [alphaResult, betaResult] = await Promise.all([
			writer.setFeatureSettings(alphaSettings, { value: 3 }),
			writer.setFeatureSettings(betaSettings, { value: 4 }),
		]);

		expect(alphaResult).toEqual({ kind: "conflict", namespace: "alpha" });
		expect(betaResult).toEqual({ kind: "saved" });
		const written = JSON.parse(readFileSync(join(directory, "settings.json"), "utf8"));
		expect(written.features).toEqual({ alpha: { value: 2 }, beta: { value: 4 } });
		expect(writer.getFeatureSettings(alphaSettings)).toEqual({ value: 2 });
	});

	it("carries the conflict field in the settings error, not only in the message", async () => {
		const directory = tempDir();
		const first = SettingsManager.create(directory, directory);
		const second = SettingsManager.create(directory, directory);

		await first.setFeatureSettings(alphaSettings, { value: 1 });
		expect(await second.setFeatureSettings(alphaSettings, { value: 3 })).toEqual({
			kind: "conflict",
			namespace: "alpha",
		});

		const conflicts = second
			.drainErrors()
			.filter((entry) => entry.conflict !== undefined)
			.map((entry) => entry.conflict);
		expect(conflicts).toContainEqual({ field: "features", nestedKey: "alpha" });
	});

	it("does not attribute a core write conflict to a feature namespace", async () => {
		const directory = tempDir();
		const external = SettingsManager.create(directory, directory);
		const manager = SettingsManager.create(directory, directory);
		external.setHideThinkingBlock(true);
		await external.flush();

		manager.setHideThinkingBlock(false);
		const result = await manager.setFeatureSettings(alphaSettings, { value: 2 });

		expect(result).toEqual({ kind: "saved" });
		const conflicts = manager
			.drainErrors()
			.filter((entry) => entry.conflict !== undefined)
			.map((entry) => entry.conflict);
		expect(conflicts).toEqual([{ field: "hideThinkingBlock" }]);
	});

	it("saves a core write when only a feature namespace changed on disk", async () => {
		const directory = tempDir();
		const first = SettingsManager.create(directory, directory);
		const second = SettingsManager.create(directory, directory);

		await first.setFeatureSettings(alphaSettings, { value: 1 });
		second.setHideThinkingBlock(true);
		await second.flush();

		const written = JSON.parse(readFileSync(join(directory, "settings.json"), "utf8"));
		expect(written.features).toEqual({ alpha: { value: 1 } });
		expect(written.featureSettingsVersions).toEqual({ alpha: 1 });
	});

	it("keeps the project layer writable when trusted", async () => {
		const directory = tempDir();
		const manager = SettingsManager.create(directory, directory);
		const result = await manager.setFeatureSettings(alphaSettings, { value: 5 }, { scope: "project" });

		expect(result).toEqual({ kind: "saved" });
		const path = join(directory, CONFIG_DIR_NAME, "settings.json");
		expect(existsSync(path)).toBe(true);
		const written = JSON.parse(readFileSync(path, "utf8"));
		expect(written.features).toEqual({ alpha: { value: 5 } });
	});
});
