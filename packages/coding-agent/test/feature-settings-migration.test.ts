import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	defineFeatureSettings,
	migrateFeatureSettings,
	setFeatureSettingsDefinitionsForTests,
} from "../src/core/feature-settings.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { fixtureSettings } from "./fixtures/feature/settings.ts";

const tempDirs: string[] = [];
let restoreDefinitions: () => void;

function throwingSettings() {
	return defineFeatureSettings({
		namespace: "throwing",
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
	it("runs contiguous feature migrations for the file version", () => {
		const settings: Record<string, unknown> = { features: { fixture: { limit: "4" } } };

		expect(migrateFeatureSettings(settings, 1)).toBe(true);
		expect(settings.features).toEqual({ fixture: { limit: 4, labels: [] } });

		expect(migrateFeatureSettings(settings, 2)).toBe(false);
		expect(migrateFeatureSettings({}, 1)).toBe(false);
		expect(migrateFeatureSettings({ features: [] }, 1)).toBe(false);
	});

	it("fails the load when a feature migration throws", () => {
		const settings: Record<string, unknown> = { features: { throwing: { value: 1 } } };
		expect(() => migrateFeatureSettings(settings, 1)).toThrow(/migration failed/);
	});

	it("rejects a migration chain that does not start at 1 or is not contiguous", () => {
		const schema = Type.Object({ value: Type.Optional(Type.Number()) });
		expect(() =>
			defineFeatureSettings({
				namespace: "bad",
				schema,
				defaults: { value: 0 },
				migrations: [{ from: 2, to: 3, migrate: (raw) => raw }],
			}),
		).toThrow(/migration/);
		expect(() =>
			defineFeatureSettings({
				namespace: "bad",
				schema,
				defaults: { value: 0 },
				migrations: [
					{ from: 1, to: 2, migrate: (raw) => raw },
					{ from: 3, to: 4, migrate: (raw) => raw },
				],
			}),
		).toThrow(/migration/);
	});

	it("migrates a v1 file, writes v2, and keeps a .bak", () => {
		const directory = tempDir();
		const settingsPath = join(directory, "settings.json");
		const original = `${JSON.stringify({ schemaVersion: 1, features: { fixture: { limit: "4" } } })}\n`;
		writeFileSync(settingsPath, original);

		const manager = SettingsManager.create(directory, directory);

		expect(manager.getFeatureSettings(fixtureSettings)).toEqual({
			enabled: true,
			limit: 4,
			labels: [],
			nested: { a: 1, b: 2 },
		});
		const written = JSON.parse(readFileSync(settingsPath, "utf8"));
		expect(written.schemaVersion).toBe(2);
		expect(written.features).toEqual({ fixture: { limit: 4, labels: [] } });
		expect(readFileSync(`${settingsPath}.bak`, "utf8")).toBe(original);
	});

	it("quarantines a file whose feature migration throws", () => {
		const directory = tempDir();
		const settingsPath = join(directory, "settings.json");
		writeFileSync(settingsPath, `${JSON.stringify({ schemaVersion: 1, features: { throwing: { value: 1 } } })}\n`);

		const manager = SettingsManager.create(directory, directory);

		expect(manager.getSettings()).toEqual({});
		expect(manager.drainErrors().some((error) => error.error.message.includes("migration failed"))).toBe(true);
		expect(existsSync(settingsPath)).toBe(false);
		expect(readdirSync(directory).some((file) => file.includes(".broken-"))).toBe(true);
	});
});
