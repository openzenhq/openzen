import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIG_DIR_NAME } from "../src/config.ts";
import {
	defineFeatureSettings,
	migrateFeatureSettings,
	setFeatureSettingsDefinitionsForTests,
} from "../src/core/feature-settings.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { fixtureSettings } from "./fixtures/feature/settings.ts";

const tempDirs: string[] = [];
let restoreDefinitions: () => void;

function migrateAlphaV1ToV2(raw: Record<string, unknown>): void {
	if (typeof raw.value === "string") raw.value = Number(raw.value);
}

function migrateBetaV1ToV2(raw: Record<string, unknown>): void {
	raw.renamed = raw.value;
	delete raw.value;
}

function migrateBetaV2ToV3(raw: Record<string, unknown>): void {
	raw.renamed = Number(raw.renamed) + 1;
}

const alphaSettings = defineFeatureSettings({
	namespace: "alpha",
	version: 2,
	schema: Type.Object({ value: Type.Optional(Type.Number()) }),
	defaults: { value: 0 },
	migrations: [{ from: 1, to: 2, migrate: migrateAlphaV1ToV2 }],
});

const betaSettings = defineFeatureSettings({
	namespace: "beta",
	version: 3,
	schema: Type.Object({ renamed: Type.Optional(Type.Number()) }),
	defaults: { renamed: 0 },
	migrations: [
		{ from: 1, to: 2, migrate: migrateBetaV1ToV2 },
		{ from: 2, to: 3, migrate: migrateBetaV2ToV3 },
	],
});

function throwingSettings() {
	return defineFeatureSettings({
		namespace: "throwing",
		version: 2,
		schema: Type.Object({ value: Type.Optional(Type.Number()) }),
		defaults: { value: 0 },
		migrations: [
			{
				from: 1,
				to: 2,
				migrate: function migrateThrowingSettingsV1ToV2() {
					throw new Error("migration failed");
				},
			},
		],
	});
}

beforeEach(() => {
	restoreDefinitions = setFeatureSettingsDefinitionsForTests({
		alpha: alphaSettings,
		beta: betaSettings,
		fixture: fixtureSettings,
		throwing: throwingSettings(),
	});
});

afterEach(() => {
	restoreDefinitions();
	for (const directory of tempDirs.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

function tempDir(): string {
	const directory = mkdtempSync(join(tmpdir(), "openzen-feature-settings-migration-"));
	tempDirs.push(directory);
	return directory;
}

describe("feature settings migration", () => {
	it("runs one feature's local migration without changing the global file version", () => {
		const settings: Record<string, unknown> = { features: { alpha: { value: "4" } } };

		expect(migrateFeatureSettings(settings)).toBe(true);
		expect(settings.features).toEqual({ alpha: { value: 4 } });
		expect(settings.featureSettingsVersions).toEqual({ alpha: 2 });
		expect(settings.schemaVersion).toBeUndefined();

		expect(migrateFeatureSettings(settings)).toBe(false);
		expect(migrateFeatureSettings({})).toBe(false);
		expect(migrateFeatureSettings({ features: [] })).toBe(false);
	});

	it("migrates two features independently", () => {
		const settings: Record<string, unknown> = {
			features: { alpha: { value: "5" }, beta: { value: 1 } },
		};

		expect(migrateFeatureSettings(settings)).toBe(true);
		expect(settings.features).toEqual({ alpha: { value: 5 }, beta: { renamed: 2 } });
		expect(settings.featureSettingsVersions).toEqual({ alpha: 2, beta: 3 });
	});

	it("treats a missing per-feature version as version 1", () => {
		const settings: Record<string, unknown> = { features: { alpha: { value: "7" } } };

		expect(migrateFeatureSettings(settings)).toBe(true);
		expect(settings.features).toEqual({ alpha: { value: 7 } });
		expect(settings.featureSettingsVersions).toEqual({ alpha: 2 });
	});

	it("fails the load when a feature migration throws", () => {
		const settings: Record<string, unknown> = { features: { throwing: { value: 1 } } };
		expect(() => migrateFeatureSettings(settings)).toThrow(/migration failed/);
	});

	it("rejects an invalid version, a chain that does not start at 1, or one that does not reach it", () => {
		const schema = Type.Object({ value: Type.Optional(Type.Number()) });
		expect(() =>
			defineFeatureSettings({
				namespace: "bad",
				version: 0,
				schema,
				defaults: { value: 0 },
				migrations: [],
			}),
		).toThrow(/version/);
		expect(() =>
			defineFeatureSettings({
				namespace: "bad",
				version: 3,
				schema,
				defaults: { value: 0 },
				migrations: [{ from: 2, to: 3, migrate: (raw) => raw }],
			}),
		).toThrow(/migration/);
		expect(() =>
			defineFeatureSettings({
				namespace: "bad",
				version: 3,
				schema,
				defaults: { value: 0 },
				migrations: [{ from: 1, to: 2, migrate: (raw) => raw }],
			}),
		).toThrow(/migration/);
		expect(() =>
			defineFeatureSettings({
				namespace: "bad",
				version: 3,
				schema,
				defaults: { value: 0 },
				migrations: [
					{ from: 1, to: 2, migrate: (raw) => raw },
					{ from: 3, to: 4, migrate: (raw) => raw },
				],
			}),
		).toThrow(/migration/);
	});

	it("migrates a v2 file to v3, initializes the feature version, and keeps a .bak", () => {
		const directory = tempDir();
		const settingsPath = join(directory, "settings.json");
		const original = `${JSON.stringify({ schemaVersion: 2, features: { fixture: { limit: "4" } } })}\n`;
		writeFileSync(settingsPath, original);

		const manager = SettingsManager.create(directory, directory);

		expect(manager.getFeatureSettings(fixtureSettings)).toEqual({
			enabled: true,
			limit: 4,
			labels: [],
			nested: { a: 1, b: 2 },
		});
		const written = JSON.parse(readFileSync(settingsPath, "utf8"));
		expect(written.schemaVersion).toBe(3);
		expect(written.features).toEqual({ fixture: { limit: 4, labels: [] } });
		expect(written.featureSettingsVersions).toEqual({ fixture: 2 });
		expect(readFileSync(`${settingsPath}.bak`, "utf8")).toBe(original);
	});

	it("migrates global and project scopes independently and writes each version", () => {
		const directory = tempDir();
		const globalPath = join(directory, "settings.json");
		const projectPath = join(directory, CONFIG_DIR_NAME, "settings.json");
		mkdirSync(join(directory, CONFIG_DIR_NAME), { recursive: true });
		writeFileSync(globalPath, `${JSON.stringify({ schemaVersion: 2, features: { alpha: { value: "3" } } })}\n`);
		writeFileSync(projectPath, `${JSON.stringify({ schemaVersion: 2, features: { fixture: { limit: "6" } } })}\n`);

		const manager = SettingsManager.create(directory, directory);

		expect(manager.getGlobalSettings().features).toEqual({ alpha: { value: 3 } });
		expect(manager.getProjectSettings().features).toEqual({ fixture: { limit: 6, labels: [] } });
		const globalWritten = JSON.parse(readFileSync(globalPath, "utf8"));
		const projectWritten = JSON.parse(readFileSync(projectPath, "utf8"));
		expect(globalWritten.schemaVersion).toBe(3);
		expect(globalWritten.featureSettingsVersions).toEqual({ alpha: 2 });
		expect(projectWritten.schemaVersion).toBe(3);
		expect(projectWritten.featureSettingsVersions).toEqual({ fixture: 2 });
	});

	it("leaves a scope read-only when a stored feature version is newer", async () => {
		const directory = tempDir();
		const settingsPath = join(directory, "settings.json");
		const original = `${JSON.stringify({
			schemaVersion: 3,
			features: { alpha: { value: 9, future: true } },
			featureSettingsVersions: { alpha: 3 },
		})}\n`;
		writeFileSync(settingsPath, original);

		const manager = SettingsManager.create(directory, directory);

		expect(manager.getFeatureSettings(alphaSettings)).toEqual({ value: 0 });
		expect(manager.drainWarnings().some((warning) => warning.message.includes("newer"))).toBe(true);

		const result = await manager.setFeatureSettings(alphaSettings, { value: 1 });

		expect(result.kind).toBe("readonly");
		if (result.kind === "readonly") expect(result.reason).toMatch(/newer/);
		expect(readFileSync(settingsPath, "utf8")).toBe(original);
	});

	it("quarantines a file whose feature migration throws", () => {
		const directory = tempDir();
		const settingsPath = join(directory, "settings.json");
		writeFileSync(settingsPath, `${JSON.stringify({ schemaVersion: 3, features: { throwing: { value: 1 } } })}\n`);

		const manager = SettingsManager.create(directory, directory);

		expect(manager.getSettings()).toEqual({});
		expect(manager.drainErrors().some((error) => error.error.message.includes("migration failed"))).toBe(true);
		expect(existsSync(settingsPath)).toBe(false);
		expect(readdirSync(directory).some((file) => file.includes(".broken-"))).toBe(true);
	});
});
