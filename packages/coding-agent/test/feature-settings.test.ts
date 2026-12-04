import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { validateSettingsValues } from "../src/core/config-validation.ts";
import type { ExtensionAPI } from "../src/core/extensions/types.ts";
import {
	defineFeatureSettings,
	type FeatureSettingsDefinition,
	getFeatureSettings,
	setFeatureSettingsDefinitionsForTests,
} from "../src/core/feature-settings.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import {
	buildFeatureSettingsSchema,
	CURRENT_SETTINGS_VERSION,
	type Settings,
	SettingsSchema,
} from "../src/core/settings-schema.ts";
import { fixtureSettings } from "./fixtures/feature/settings.ts";
import { createHarness } from "./suite/harness.ts";

const tempDirs: string[] = [];
let restoreDefinitions: () => void;

beforeEach(() => {
	restoreDefinitions = setFeatureSettingsDefinitionsForTests({ fixture: fixtureSettings });
});

afterEach(() => {
	restoreDefinitions();
	for (const directory of tempDirs.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

function tempDir(): string {
	const directory = mkdtempSync(join(tmpdir(), "openzen-feature-settings-"));
	tempDirs.push(directory);
	return directory;
}

function asSettings(value: Record<string, unknown>): Settings {
	return value as Settings;
}

describe("feature settings", () => {
	it("merges stored values over defaults and returns a fresh object", () => {
		const settings = asSettings({
			features: { fixture: { limit: 7, labels: ["a"], nested: { a: 5 } } },
		});

		const first = getFeatureSettings(settings, fixtureSettings);
		expect(first).toEqual({
			enabled: true,
			limit: 7,
			labels: ["a"],
			nested: { a: 5, b: 2 },
		});

		first.labels?.push("mutated");
		if (first.nested) first.nested.a = 99;
		expect(getFeatureSettings(settings, fixtureSettings)).toEqual({
			enabled: true,
			limit: 7,
			labels: ["a"],
			nested: { a: 5, b: 2 },
		});
	});

	it("uses defaults for undefined stored values and absent feature objects", () => {
		expect(
			getFeatureSettings(asSettings({ features: { fixture: { enabled: undefined, limit: 0 } } }), fixtureSettings),
		).toEqual({ enabled: true, limit: 0, labels: [], nested: { a: 1, b: 2 } });
		expect(getFeatureSettings(asSettings({}), fixtureSettings)).toEqual({
			enabled: true,
			limit: 3,
			labels: [],
			nested: { a: 1, b: 2 },
		});
	});

	it("rejects definitions that are not registered or replaced", () => {
		const other = defineFeatureSettings({
			namespace: "other",
			version: 1,
			schema: Type.Object({ value: Type.Optional(Type.Number()) }),
			defaults: { value: 0 },
			migrations: [],
		});
		expect(() => getFeatureSettings(asSettings({}), other)).toThrow(/not registered/);

		const replaced = {
			...fixtureSettings,
			schema: Type.Object({ enabled: Type.Optional(Type.String()) }),
		} as unknown as FeatureSettingsDefinition<typeof fixtureSettings.schema>;
		expect(() => getFeatureSettings(asSettings({}), replaced)).toThrow(/registered schema/);
	});

	it("composes a closed feature object into the settings schema", () => {
		const schemaObject = (schema: unknown) =>
			schema as { additionalProperties?: boolean; properties?: Record<string, unknown> };
		const featureSchema = buildFeatureSettingsSchema({ fixture: fixtureSettings });
		expect(schemaObject(featureSchema).additionalProperties).toBe(false);
		expect(Object.hasOwn(schemaObject(featureSchema).properties ?? {}, "fixture")).toBe(true);
		expect(Value.Check(featureSchema, { fixture: { enabled: true, nested: { a: 2 } } })).toBe(true);
		expect(Value.Check(featureSchema, { fixture: { limit: -1 } })).toBe(false);
		expect(Value.Check(featureSchema, { unknown: {} })).toBe(false);

		const liveFeatureSchema = SettingsSchema.properties.features;
		expect(schemaObject(liveFeatureSchema).additionalProperties).toBe(false);
		expect(Value.Check(liveFeatureSchema!, { fixture: {} })).toBe(false);
		expect(CURRENT_SETTINGS_VERSION).toBe(3);
	});

	it("prunes the smallest invalid feature leaf and keeps unknown namespaces", () => {
		const schema = Type.Object({ features: buildFeatureSettingsSchema({ fixture: fixtureSettings }) });
		const settings = {
			features: {
				fixture: { enabled: "yes", limit: 5, labels: ["keep"] },
				unknown: { anything: true },
			},
		};

		const result = validateSettingsValues(settings, schema);

		expect(result.pruned).toEqual(["features.fixture.enabled"]);
		expect(settings.features.fixture).toEqual({ limit: 5, labels: ["keep"] });
		expect(settings.features.unknown).toEqual({ anything: true });
	});

	it("reads and writes through SettingsManager", async () => {
		const manager = SettingsManager.inMemory();

		expect(manager.getFeatureSettings(fixtureSettings)).toEqual({
			enabled: true,
			limit: 3,
			labels: [],
			nested: { a: 1, b: 2 },
		});

		const saved = await manager.setFeatureSettings(fixtureSettings, {
			enabled: false,
			limit: 5,
			labels: ["x"],
			nested: { a: 4, b: 5 },
		});
		expect(saved).toEqual({ kind: "saved" });
		expect(manager.getFeatureSettings(fixtureSettings)).toEqual({
			enabled: false,
			limit: 5,
			labels: ["x"],
			nested: { a: 4, b: 5 },
		});
	});

	it("keeps the caller's feature settings object out of the manager", async () => {
		const manager = SettingsManager.inMemory();
		const value = { enabled: true, limit: 7, labels: ["kept"], nested: { a: 2, b: 3 } };

		expect(await manager.setFeatureSettings(fixtureSettings, value)).toEqual({ kind: "saved" });
		value.limit = 99;
		value.labels.push("mutated");
		value.nested.a = 88;

		expect(manager.getFeatureSettings(fixtureSettings)).toMatchObject({
			limit: 7,
			labels: ["kept"],
			nested: { a: 2, b: 3 },
		});
	});

	it("returns invalid before writing", async () => {
		const manager = SettingsManager.inMemory();
		const before = manager.getSettings();

		const schemaInvalid = await manager.setFeatureSettings(fixtureSettings, { limit: -1 });
		expect(schemaInvalid.kind).toBe("invalid");
		expect(schemaInvalid.kind === "invalid" ? schemaInvalid.issues.length : 0).toBeGreaterThan(0);

		const semanticInvalid = await manager.setFeatureSettings(fixtureSettings, { limit: 101 });
		expect(semanticInvalid).toEqual({ kind: "invalid", issues: ["limit must be at most 100"] });
		expect(manager.getSettings()).toEqual(before);
	});

	it("returns readonly for a newer settings file", async () => {
		const directory = tempDir();
		writeFileSync(join(directory, "settings.json"), `${JSON.stringify({ schemaVersion: 4 })}\n`);
		const manager = SettingsManager.create(directory, directory);

		const result = await manager.setFeatureSettings(fixtureSettings, { limit: 5 });

		expect(result.kind).toBe("readonly");
		if (result.kind === "readonly") expect(result.reason).toMatch(/read-only/);
	});

	it("returns readonly for an untrusted project layer", async () => {
		const directory = tempDir();
		const manager = SettingsManager.create(directory, directory, { projectTrusted: false });

		const result = await manager.setFeatureSettings(fixtureSettings, { limit: 5 }, { scope: "project" });

		expect(result).toEqual({ kind: "readonly", reason: "Project is not trusted" });
	});

	it("exposes feature settings through the extension API", async () => {
		let api: ExtensionAPI | undefined;
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					api = pi;
				},
			],
		});
		try {
			if (!api) throw new Error("extension API was not captured");
			expect(typeof api.getFeatureSettings).toBe("function");
			expect(api.getFeatureSettings(fixtureSettings)).toEqual({
				enabled: true,
				limit: 3,
				labels: [],
				nested: { a: 1, b: 2 },
			});
			expect(await api.setFeatureSettings(fixtureSettings, { limit: 9 })).toEqual({ kind: "saved" });
			expect(harness.settingsManager.getFeatureSettings(fixtureSettings).limit).toBe(9);
		} finally {
			harness.cleanup();
		}
	});
});
