import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import {
	checkEnvAllowlist,
	checkEnvironmentAccesses,
	checkFeatureSessionEntries,
	checkSessionEntryVersions,
	checkSettingsMigrations,
	checkToolApprovals,
	checkToolTargets,
	collectFeatureMigrationNames,
	collectFeatureSettingsMigrationNames,
	collectSettingsKeys,
	extractMigrateSettingsNames,
	hashSchemaShape,
	updateFeatureEntrySnapshot,
	updateSessionSnapshot,
	updateSettingsSnapshot,
} from "./check-foundation.mjs";
import { openSourceProgram } from "./lib/ts-scan.mjs";

function createFixtureSchema() {
	return {
		$schema: "https://json-schema.org/draft/2020-12/schema",
		required: [],
		additionalProperties: true,
		properties: {
			$schema: { type: "string" },
			a: { type: "boolean", default: true },
			b: { type: "string" },
			c: { type: "object", properties: { d: { type: "number", default: 1 } } },
			u: { anyOf: [{ const: "x" }, { const: "y" }] },
			rec: { type: "object", patternProperties: { "^.*$": { type: "number" } } },
			open: { type: "object", additionalProperties: true },
		},
	};
}

function snapshotOf(schema, { omit = [] } = {}) {
	const keys = {};
	for (const [name, entry] of collectSettingsKeys(schema)) {
		if (!omit.includes(name)) keys[name] = { ...entry };
	}
	return { version: 1, keys };
}

function emptyRetirements() {
	return { version: 1, entries: [] };
}

test("collectSettingsKeys walks properties and stops at record boundaries", () => {
	const keys = collectSettingsKeys(createFixtureSchema());
	assert.deepEqual(
		[...keys.keys()],
		["a", "b", "c", "c.d", "u", "rec", "open"],
	);
});

test("accepting the first feature namespace does not rewrite the features container hash", () => {
	const schema = {
		type: "object",
		properties: {
			features: { type: "object", additionalProperties: false, properties: {} },
		},
	};
	const baseline = snapshotOf(schema);
	schema.properties.features.properties.fixture = {
		type: "object",
		properties: { limit: { type: "number", default: 1 } },
	};

	const keys = collectSettingsKeys(schema);
	assert.equal(keys.get("features").shapeHash, baseline.keys.features.shapeHash);
	assert.equal(keys.has("features.fixture"), true);
	assert.equal(keys.has("features.fixture.limit"), true);

	const problems = checkSettingsMigrations({
		schema,
		baseline,
		retirements: emptyRetirements(),
		migrationNames: new Set(),
	});
	assert.equal(
		problems.some((problem) => problem.kind === "setting-type-changed" && problem.detail === "features"),
		false,
	);
	assert.equal(
		problems.some((problem) => problem.kind === "setting-new" && problem.detail === "features.fixture"),
		true,
	);

	const updated = updateSettingsSnapshot({
		schema,
		snapshot: baseline,
		retirements: emptyRetirements(),
		migrationNames: new Set(),
		acceptNew: true,
		reason: "add fixture settings",
	});
	assert.deepEqual(updated.blocked, []);
	assert.equal(updated.snapshot.keys.features.shapeHash, baseline.keys.features.shapeHash);
	assert.equal(updated.snapshot.keys["features.fixture"].reason, "add fixture settings");
});

test("new optional settings keys require --accept-new with a reason", () => {
	const schema = createFixtureSchema();
	const baseline = snapshotOf(schema, { omit: ["b"] });
	const retirements = emptyRetirements();
	const migrationNames = new Set(["b"]);

	const problems = checkSettingsMigrations({ schema, baseline, retirements, migrationNames });
	assert.equal(problems.some((problem) => problem.kind === "setting-new" && problem.detail.includes("b")), true);

	const blocked = updateSettingsSnapshot({
		schema,
		snapshot: baseline,
		retirements,
		migrationNames,
		acceptNew: false,
		reason: "",
	});
	assert.ok(blocked.blocked.length > 0);

	const accepted = updateSettingsSnapshot({
		schema,
		snapshot: baseline,
		retirements,
		migrationNames,
		acceptNew: true,
		reason: "added b",
	});
	assert.deepEqual(accepted.blocked, []);
	assert.equal(accepted.snapshot.keys.b.reason, "added b");
	assert.deepEqual({ ...accepted.snapshot.keys.b, reason: undefined }, { ...collectSettingsKeys(schema).get("b"), reason: undefined });
});

test("a new optional key with a default is still setting-new", () => {
	const schema = createFixtureSchema();
	schema.properties.b = { type: "string", default: "x" };
	const baseline = snapshotOf(schema, { omit: ["b"] });
	const problems = checkSettingsMigrations({
		schema,
		baseline,
		retirements: emptyRetirements(),
		migrationNames: new Set(["b"]),
	});
	assert.equal(problems.some((problem) => problem.kind === "setting-new"), true);

	const accepted = updateSettingsSnapshot({
		schema,
		snapshot: baseline,
		retirements: emptyRetirements(),
		migrationNames: new Set(["b"]),
		acceptNew: true,
		reason: "added b",
	});
	assert.deepEqual(accepted.blocked, []);
});

test("a new required key without a default is fatal even with --accept-new", () => {
	const schema = createFixtureSchema();
	schema.properties.r = { type: "string" };
	schema.required = ["r"];
	const baseline = snapshotOf(schema, { omit: ["r"] });
	const problems = checkSettingsMigrations({
		schema,
		baseline,
		retirements: emptyRetirements(),
		migrationNames: new Set(),
	});
	assert.equal(problems.some((problem) => problem.kind === "setting-new-required"), true);

	const accepted = updateSettingsSnapshot({
		schema,
		snapshot: baseline,
		retirements: emptyRetirements(),
		migrationNames: new Set(),
		acceptNew: true,
		reason: "added r",
	});
	assert.equal(accepted.blocked.some((problem) => problem.kind === "setting-new-required"), true);
});

test("removed settings need a matching retirement", () => {
	const schema = createFixtureSchema();
	const baseline = snapshotOf(schema);
	delete schema.properties.a;
	const retirements = emptyRetirements();
	const migrationNames = new Set(["a"]);

	const problems = checkSettingsMigrations({ schema, baseline, retirements, migrationNames });
	assert.equal(problems.some((problem) => problem.kind === "setting-removed" && problem.detail.includes("a")), true);

	const covered = { version: 1, entries: [{ from: "a", to: null }] };
	assert.deepEqual(checkSettingsMigrations({ schema, baseline, retirements: covered, migrationNames }), []);

	const updated = updateSettingsSnapshot({
		schema,
		snapshot: baseline,
		retirements: covered,
		migrationNames,
		acceptNew: false,
		reason: "",
	});
	assert.deepEqual(updated.blocked, []);
	assert.equal(Object.hasOwn(updated.snapshot.keys, "a"), false);
});

test("type changes need a retirement marked typeChange and refresh the hash", () => {
	const schema = createFixtureSchema();
	const baseline = snapshotOf(schema);
	schema.properties.a.type = "string";
	schema.properties.a.default = undefined;
	delete schema.properties.a.default;
	const migrationNames = new Set(["a"]);

	const problems = checkSettingsMigrations({
		schema,
		baseline,
		retirements: emptyRetirements(),
		migrationNames,
	});
	assert.equal(problems.some((problem) => problem.kind === "setting-type-changed"), true);

	const covered = { version: 1, entries: [{ from: "a", to: "a", typeChange: true }] };
	assert.deepEqual(checkSettingsMigrations({ schema, baseline, retirements: covered, migrationNames }), []);

	const updated = updateSettingsSnapshot({
		schema,
		snapshot: baseline,
		retirements: covered,
		migrationNames,
		acceptNew: false,
		reason: "",
	});
	assert.deepEqual(updated.blocked, []);
	assert.equal(updated.snapshot.keys.a.shapeHash, collectSettingsKeys(schema).get("a").shapeHash);
	assert.notEqual(updated.snapshot.keys.a.shapeHash, baseline.keys.a.shapeHash);
});

test("shape hashes track required and default presence but not annotations", () => {
	const schema = createFixtureSchema();
	const node = schema.properties.a;
	const base = hashSchemaShape({ required: false, hasDefault: true, node }, schema);
	const required = hashSchemaShape({ required: true, hasDefault: true, node }, schema);
	assert.notEqual(base, required);

	const withoutDefault = hashSchemaShape({ required: false, hasDefault: false, node: { type: "boolean" } }, schema);
	assert.notEqual(base, withoutDefault);

	const annotated = hashSchemaShape(
		{ required: false, hasDefault: true, node: { type: "boolean", default: true, description: "changed" } },
		schema,
	);
	assert.equal(base, annotated);

	const defaultChanged = hashSchemaShape(
		{ required: false, hasDefault: true, node: { type: "boolean", default: false } },
		schema,
	);
	assert.equal(base, defaultChanged);
});

test("shape hashes resolve local $ref and normalize anyOf branches", () => {
	const schema = {
		properties: {
			level: { $ref: "#/$defs/Level" },
			skills: {
				anyOf: [
					{ type: "array", items: { type: "string" } },
					{ type: "object", properties: { custom: { type: "array", items: { type: "string" } } } },
				],
			},
		},
		$defs: { Level: { enum: ["low", "high"] } },
	};
	const keys = collectSettingsKeys(schema);
	const level = keys.get("level").shapeHash;
	const skills = keys.get("skills").shapeHash;

	const changedRef = structuredClone(schema);
	changedRef.$defs.Level.enum[1] = "max";
	assert.notEqual(collectSettingsKeys(changedRef).get("level").shapeHash, level);

	const changedBranch = structuredClone(schema);
	changedBranch.properties.skills.anyOf[1].properties.custom.type = "string";
	assert.notEqual(collectSettingsKeys(changedBranch).get("skills").shapeHash, skills);

	const reorderedBranch = structuredClone(schema);
	reorderedBranch.properties.skills.anyOf.reverse();
	assert.equal(collectSettingsKeys(reorderedBranch).get("skills").shapeHash, skills);
});

test("settings key collection descends through local $ref definitions", () => {
	const schema = {
		type: "object",
		properties: { o: { $ref: "#/$defs/object" } },
		$defs: {
			object: {
				type: "object",
				properties: { x: { type: "string" } },
				required: ["x"],
			},
		},
	};
	const keys = collectSettingsKeys(schema);
	assert.deepEqual([...keys.keys()].sort(), ["o", "o.x"]);
	assert.equal(keys.get("o.x").required, true);
});

test("shape hashes use code-unit ordering independent of the host locale", () => {
	const schema = {
		type: "object",
		properties: { value: { anyOf: [{ enum: ["a"] }, { enum: ["B"] }] } },
	};
	// Fixed vector: "B" sorts before "a" by code unit, which a locale-aware sort can invert.
	assert.equal(
		collectSettingsKeys(schema).get("value").shapeHash,
		"sha256:da649d7aec62e9df4292235c5cb84afa0219634bbf7804f69dc7110319238f8b",
	);
});

test("live settings shape reaches the $ref definition", () => {
	const schema = JSON.parse(readFileSync(resolve("packages/coding-agent/schemas/settings.schema.json"), "utf8"));
	assert.equal(schema.properties.defaultThinkingLevel.$ref, "#/$defs/ModelThinkingLevel");
	const keys = collectSettingsKeys(schema);
	const before = keys.get("defaultThinkingLevel").shapeHash;

	const mutated = structuredClone(schema);
	mutated.$defs.ModelThinkingLevel.enum[0] = "tiny";
	assert.notEqual(collectSettingsKeys(mutated).get("defaultThinkingLevel").shapeHash, before);

	for (const name of [
		"steeringMode",
		"retry.provider.maxRetryDelayMs",
		"compaction.modelOverrides",
		"defaultThinkingLevel",
		"skills",
	]) {
		assert.equal(keys.has(name), true, `live schema should contain ${name}`);
	}
	assert.ok(keys.size > 50, `expected more than 50 live settings keys, got ${keys.size}`);
});

test("retirements must be handled by migrateSettings and target live keys", () => {
	const schema = createFixtureSchema();
	const baseline = snapshotOf(schema);
	const unhandled = checkSettingsMigrations({
		schema,
		baseline,
		retirements: { version: 1, entries: [{ from: "ghost", to: null }] },
		migrationNames: new Set(),
	});
	assert.equal(unhandled.some((problem) => problem.kind === "retirement-unhandled"), true);

	const missingTarget = checkSettingsMigrations({
		schema,
		baseline,
		retirements: { version: 1, entries: [{ from: "a", to: "missing.target" }] },
		migrationNames: new Set(["a"]),
	});
	assert.equal(missingTarget.some((problem) => problem.kind === "retirement-target-missing"), true);
});

test("a missing migrateSettings method is reported", () => {
	const schema = createFixtureSchema();
	const problems = checkSettingsMigrations({
		schema,
		baseline: snapshotOf(schema),
		retirements: emptyRetirements(),
		migrationNames: null,
	});
	assert.equal(problems.some((problem) => problem.kind === "migration-method-missing"), true);
});

test("extractMigrateSettingsNames collects identifiers, property names, and string literals", (t) => {
	const directory = mkdtempSync(join(tmpdir(), "openzen-foundation-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const file = join(directory, "settings-manager.ts");
	writeFileSync(
		file,
		`class SettingsManager {
	private static migrateSettings(settings: Record<string, unknown>): Settings {
		if ("oldName" in settings) {
			settings.newName = settings.queueMode;
		}
		return settings as Settings;
	}
}
`,
	);
	const program = openSourceProgram({ root: directory, files: [file] });
	try {
		const names = extractMigrateSettingsNames(program.getSourceFile(file));
		assert.equal(names?.has("oldName"), true);
		assert.equal(names?.has("queueMode"), true);
		assert.equal(names?.has("newName"), true);
	} finally {
		program.close();
	}
});

test("extractMigrateSettingsNames returns null when the method is absent", (t) => {
	const directory = mkdtempSync(join(tmpdir(), "openzen-foundation-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const file = join(directory, "settings-manager.ts");
	writeFileSync(file, "class SettingsManager {}\n");
	const program = openSourceProgram({ root: directory, files: [file] });
	try {
		assert.equal(extractMigrateSettingsNames(program.getSourceFile(file)), null);
	} finally {
		program.close();
	}
});

const sessionSnapshot = {
	version: 1,
	currentVersion: 3,
	entries: { message: { version: 3 }, label: { version: 3 } },
};

test("session entry versions match the snapshot", () => {
	assert.equal(
		checkSessionEntryVersions({
			currentVersion: 3,
			introduced: { message: 3, label: 3 },
			snapshot: sessionSnapshot,
		}).length,
		0,
	);
});

test("a new session entry without a version bump is rejected", () => {
	const problems = checkSessionEntryVersions({
		currentVersion: 3,
		introduced: { message: 3, label: 3, clock: 3 },
		snapshot: sessionSnapshot,
	});
	assert.equal(problems[0].kind, "session-entry-needs-bump");
});

test("a new session entry with a version bump must still be recorded in the snapshot", () => {
	const introduced = { message: 3, label: 3, clock: 4 };
	const bumped = checkSessionEntryVersions({ currentVersion: 4, introduced, snapshot: sessionSnapshot });
	assert.equal(bumped[0].kind, "session-entry-unrecorded");

	const updated = updateSessionSnapshot({
		currentVersion: 4,
		introduced,
		snapshot: sessionSnapshot,
		acceptNew: true,
		reason: "new clock event",
	});
	assert.deepEqual(updated.blocked, []);
	assert.deepEqual(
		checkSessionEntryVersions({ currentVersion: 4, introduced, snapshot: updated.snapshot }),
		[],
	);
});

test("malformed session snapshots fail closed instead of passing or throwing", () => {
	for (const malformed of [
		{ version: 1 },
		{ version: 1, currentVersion: 0, entries: {} },
		{ version: 1, currentVersion: 3, entries: [] },
		{ version: 1, currentVersion: 3, entries: { message: { version: "3" } } },
		{ version: 1, currentVersion: 3, entries: { message: { version: 0 } } },
	]) {
		const problems = checkSessionEntryVersions({
			currentVersion: 3,
			introduced: { message: 3 },
			snapshot: malformed,
		});
		assert.equal(problems[0].kind, "session-entry-version-invalid");

		let result;
		assert.doesNotThrow(() => {
			result = updateSessionSnapshot({
				currentVersion: 3,
				introduced: { message: 3 },
				snapshot: malformed,
				acceptNew: true,
				reason: "should not write",
			});
		});
		assert.ok(result.blocked.length > 0);
	}
});

test("removed and re-versioned session entries are rejected", () => {
	const removed = checkSessionEntryVersions({
		currentVersion: 3,
		introduced: { message: 3 },
		snapshot: sessionSnapshot,
	});
	assert.equal(removed[0].kind, "session-entry-removed");

	const changed = checkSessionEntryVersions({
		currentVersion: 3,
		introduced: { message: 2, label: 3 },
		snapshot: sessionSnapshot,
	});
	assert.equal(changed[0].kind, "session-entry-version-changed");
});

test("session entry versions outside the current version are invalid", () => {
	const problems = checkSessionEntryVersions({
		currentVersion: 3,
		introduced: { message: 4, label: 3 },
		snapshot: sessionSnapshot,
	});
	assert.equal(problems[0].kind, "session-entry-version-invalid");

	const decreased = checkSessionEntryVersions({
		currentVersion: 2,
		introduced: { message: 2, label: 2 },
		snapshot: sessionSnapshot,
	});
	assert.equal(decreased.some((problem) => problem.kind === "session-entry-version-invalid"), true);
});

test("session snapshot updates require a bump and a reason for new entries", () => {
	let result = updateSessionSnapshot({
		currentVersion: 3,
		introduced: { message: 3, label: 3, clock: 3 },
		snapshot: sessionSnapshot,
		acceptNew: false,
	});
	assert.ok(result.blocked.length > 0);

	result = updateSessionSnapshot({
		currentVersion: 3,
		introduced: { message: 3, label: 3, clock: 3 },
		snapshot: sessionSnapshot,
		acceptNew: true,
		reason: "new clock event",
	});
	assert.ok(result.blocked.length > 0);

	result = updateSessionSnapshot({
		currentVersion: 4,
		introduced: { message: 3, label: 3, clock: 4 },
		snapshot: sessionSnapshot,
		acceptNew: true,
		reason: "new clock event",
	});
	assert.deepEqual(result.blocked, []);
	assert.equal(result.snapshot.entries.clock.reason, "new clock event");
	assert.equal(result.snapshot.currentVersion, 4);

	result = updateSessionSnapshot({
		currentVersion: 4,
		introduced: { message: 3 },
		snapshot: sessionSnapshot,
		acceptNew: true,
		reason: "remove label",
	});
	assert.ok(result.blocked.length > 0);
});

test("a missing session snapshot is only created with --accept-new and a reason", () => {
	const introduced = { message: 3, label: 3 };
	let result = updateSessionSnapshot({ currentVersion: 3, introduced, acceptNew: false });
	assert.ok(result.blocked.length > 0);

	result = updateSessionSnapshot({
		currentVersion: 3,
		introduced,
		acceptNew: true,
		reason: "W0 initial session entry snapshot",
	});
	assert.deepEqual(result.blocked, []);
	assert.equal(result.snapshot.entries.message.reason, "W0 initial session entry snapshot");
	assert.equal(result.snapshot.currentVersion, 3);
});

const featureEntryDefinitions = {
	"core.job": { customType: "core.job", version: 1, migrations: [] },
};
const featureEntrySnapshot = {
	version: 1,
	entries: { "core.job": { version: 1, feature: "core", reason: "job lifecycle record" } },
	retired: [],
};

test("feature session entries match their reviewed baseline", () => {
	assert.deepEqual(
		checkFeatureSessionEntries({
			definitions: featureEntryDefinitions,
			snapshot: featureEntrySnapshot,
		}),
		[],
	);
	assert.deepEqual(
		checkFeatureSessionEntries({ definitions: {}, snapshot: undefined }),
		[],
	);
});

test("new feature session entries require --accept-new with a reason", () => {
	const definitions = {
		...featureEntryDefinitions,
		"task.run": { customType: "task.run", version: 1, migrations: [] },
	};
	const problems = checkFeatureSessionEntries({ definitions, snapshot: featureEntrySnapshot });
	assert.equal(problems.some((problem) => problem.kind === "feature-entry-new"), true);

	let result = updateFeatureEntrySnapshot({
		definitions,
		snapshot: featureEntrySnapshot,
		acceptNew: false,
		reason: "add task.run",
	});
	assert.equal(result.blocked.some((problem) => problem.kind === "feature-entry-new"), true);

	result = updateFeatureEntrySnapshot({
		definitions,
		snapshot: featureEntrySnapshot,
		acceptNew: true,
		reason: "add task.run",
	});
	assert.deepEqual(result.blocked, []);
	assert.equal(result.snapshot.entries["task.run"].reason, "add task.run");
	assert.equal(result.snapshot.entries["task.run"].feature, "task");
});

test("feature session entry version changes need a named migration", () => {
	const unnamed = Object.defineProperty(() => undefined, "name", { value: "" });
	const versioned = {
		"core.job": {
			customType: "core.job",
			version: 2,
			migrations: [
				{ from: 0, to: 1, migrate: function migrateCoreJobV0ToV1() {} },
				{ from: 1, to: 2, migrate: unnamed },
			],
		},
	};
	const problems = checkFeatureSessionEntries({ definitions: versioned, snapshot: featureEntrySnapshot });
	assert.equal(problems.some((problem) => problem.kind === "feature-entry-version-changed"), true);
	assert.equal(problems.some((problem) => problem.kind === "feature-entry-migration-missing"), true);

	let result = updateFeatureEntrySnapshot({
		definitions: versioned,
		snapshot: featureEntrySnapshot,
		acceptNew: true,
		reason: "version 2",
	});
	assert.equal(result.blocked.some((problem) => problem.kind === "feature-entry-migration-missing"), true);

	const named = {
		"core.job": {
			customType: "core.job",
			version: 2,
			migrations: [
				{ from: 0, to: 1, migrate: function migrateCoreJobV0ToV1() {} },
				{ from: 1, to: 2, migrate: function migrateCoreJobV1ToV2() {} },
			],
		},
	};
	result = updateFeatureEntrySnapshot({
		definitions: named,
		snapshot: featureEntrySnapshot,
		acceptNew: true,
		reason: "version 2",
	});
	assert.deepEqual(result.blocked, []);
	assert.equal(result.snapshot.entries["core.job"].version, 2);
});

test("feature settings migrations are collected from the registry", () => {
	const named = {
		fixture: {
			namespace: "fixture",
			migrations: [{ from: 1, to: 2, migrate: function migrateFixtureSettingsV1ToV2() {} }],
		},
	};
	const result = collectFeatureSettingsMigrationNames(named);
	assert.equal(result.names.has("migrateFixtureSettingsV1ToV2"), true);
	assert.deepEqual(result.problems, []);

	const unnamed = Object.defineProperty(() => undefined, "name", { value: "" });
	const missing = collectFeatureSettingsMigrationNames({
		fixture: { namespace: "fixture", migrations: [{ from: 1, to: 2, migrate: unnamed }] },
	});
	assert.equal(missing.problems.some((problem) => problem.kind === "feature-migration-unnamed"), true);

	// An inline arrow gets the inferred name "migrate"; it is not a descriptive named function.
	const inline = collectFeatureSettingsMigrationNames({
		fixture: { namespace: "fixture", migrations: [{ from: 1, to: 2, migrate: (raw) => raw }] },
	});
	assert.equal(inline.problems.some((problem) => problem.kind === "feature-migration-unnamed"), true);

	const mismatch = collectFeatureSettingsMigrationNames({
		fixture: { namespace: "other", migrations: [] },
	});
	assert.equal(
		mismatch.problems.some((problem) => problem.kind === "feature-settings-definition-invalid"),
		true,
	);
});

test("feature migration names are collected from definitions", () => {
	const named = {
		"task.run": {
			customType: "task.run",
			version: 2,
			migrations: [{ from: 0, to: 1, migrate: function migrateTaskRunV0ToV1() {} }],
		},
	};
	const result = collectFeatureMigrationNames(named);
	assert.equal(result.names.has("migrateTaskRunV0ToV1"), true);
	assert.deepEqual(result.problems, []);

	const unnamed = Object.defineProperty(() => undefined, "name", { value: "" });
	const missing = collectFeatureMigrationNames({
		"task.run": { customType: "task.run", version: 1, migrations: [{ from: 0, to: 1, migrate: unnamed }] },
	});
	assert.equal(missing.problems.some((problem) => problem.kind === "feature-migration-unnamed"), true);

	const inline = collectFeatureMigrationNames({
		"task.run": { customType: "task.run", version: 1, migrations: [{ from: 0, to: 1, migrate: (data) => data }] },
	});
	assert.equal(inline.problems.some((problem) => problem.kind === "feature-migration-unnamed"), true);
});

test("removed feature session entries need a retirement row", () => {
	const definitions = featureEntryDefinitions;
	const snapshot = structuredClone(featureEntrySnapshot);
	snapshot.entries["task.old"] = { version: 1, feature: "task", reason: "old" };

	let result = updateFeatureEntrySnapshot({ definitions, snapshot, acceptNew: true, reason: "remove" });
	assert.equal(result.blocked.some((problem) => problem.kind === "feature-entry-removed"), true);

	snapshot.retired = [{ customType: "task.old", reason: "replaced" }];
	result = updateFeatureEntrySnapshot({ definitions, snapshot, acceptNew: false, reason: "" });
	assert.deepEqual(result.blocked, []);
	assert.equal(Object.hasOwn(result.snapshot.entries, "task.old"), false);
});

test("malformed feature session-entry baselines fail closed", () => {
	for (const malformed of [
		{ version: 2, entries: {}, retired: [] },
		{ version: 1, entries: [] },
		{ version: 1, entries: { "core.job": { version: 1, feature: "core" } } },
		{ version: 1, entries: {}, retired: [{}] },
	]) {
		const problems = checkFeatureSessionEntries({
			definitions: featureEntryDefinitions,
			snapshot: malformed,
		});
		assert.equal(problems.some((problem) => problem.kind === "feature-entry-baseline-invalid"), true);

		let result;
		assert.doesNotThrow(() => {
			result = updateFeatureEntrySnapshot({
				definitions: featureEntryDefinitions,
				snapshot: malformed,
				acceptNew: true,
				reason: "should not write",
			});
		});
		assert.ok(result.blocked.length > 0);
	}
});

const envAllowlist = {
	version: 1,
	names: ["HOME", "TERM"],
	computed: [{ file: "src/ok.ts", reason: "dynamic" }],
};

test("environment reads and writes use OPENZEN names or the allowlist", () => {
	assert.deepEqual(
		checkEnvironmentAccesses({
			accesses: [
				{ file: "src/a.ts", line: 1, name: "OPENZEN_X", computed: false, write: false },
				{ file: "src/a.ts", line: 2, name: "HOME", computed: false, write: false },
				{ file: "src/a.ts", line: 3, name: "PI_SESSION_ID", computed: false, write: false },
				{ file: "src/ok.ts", line: 4, name: null, computed: true, write: false },
			],
			allowlist: envAllowlist,
		}),
		[],
	);

	const unknown = checkEnvironmentAccesses({
		accesses: [{ file: "src/a.ts", line: 5, name: "SOME_VAR", computed: false, write: false }],
		allowlist: envAllowlist,
	});
	assert.equal(unknown[0].kind, "env-not-openzen");
	assert.equal(unknown[0].file, "src/a.ts");
	assert.equal(unknown[0].line, 5);

	const write = checkEnvironmentAccesses({
		accesses: [{ file: "src/a.ts", line: 6, name: "SOME_VAR", computed: false, write: true }],
		allowlist: envAllowlist,
	});
	assert.equal(write[0].write, true);

	const computed = checkEnvironmentAccesses({
		accesses: [{ file: "src/b.ts", line: 7, name: null, computed: true, write: false }],
		allowlist: envAllowlist,
	});
	assert.equal(computed[0].kind, "env-computed-not-allowlisted");
});

test("environment allowlists must be well formed and justify every computed file", () => {
	assert.deepEqual(checkEnvAllowlist(envAllowlist), []);

	const problems = checkEnvAllowlist({
		version: 2,
		names: ["HOME", "HOME", ""],
		computed: [
			{ file: "src/a.ts", reason: "" },
			{ file: "src/a.ts", reason: "duplicate" },
			{ file: "", reason: "missing file" },
		],
	});
	const details = problems.map((problem) => problem.detail);
	assert.equal(problems.every((problem) => problem.kind === "env-allowlist-invalid"), true);
	assert.equal(details.includes("version must be 1"), true);
	assert.equal(details.includes("duplicate name HOME"), true);
	assert.equal(details.includes("name at index 2 must be a non-empty string"), true);
	assert.equal(details.includes("computed src/a.ts needs a non-empty reason"), true);
	assert.equal(details.includes("duplicate computed file src/a.ts"), true);
	assert.equal(details.includes("computed entry at index 2 needs a non-empty file"), true);
});

test("builtin tool approvals must cover every tool with a valid tier", () => {
	assert.deepEqual(checkToolApprovals({ names: ["read"], approvals: { read: "read" } }), []);
	assert.equal(checkToolApprovals({ names: ["read"], approvals: {} })[0].kind, "tool-approval-missing");
	assert.equal(checkToolApprovals({ names: ["read"], approvals: { read: "yolo" } })[0].kind, "tool-approval-invalid");
	assert.equal(checkToolApprovals({ names: [], approvals: { read: "read" } })[0].kind, "tool-approval-unknown");
});

test("builtin read and write tools must derive a target", () => {
	assert.deepEqual(
		checkToolTargets({ names: ["read"], approvals: { read: "read" }, targets: { read: "path" } }),
		[],
	);
	assert.equal(
		checkToolTargets({ names: ["read"], approvals: { read: "read" }, targets: {} })[0].kind,
		"tool-target-missing",
	);
	assert.equal(
		checkToolTargets({ names: ["read"], approvals: { read: "read" }, targets: { read: "file" } })[0].kind,
		"tool-target-invalid",
	);
	assert.equal(
		checkToolTargets({ names: ["read"], approvals: { read: "read" }, targets: { read: "none" } })[0].kind,
		"tool-target-not-derivable",
	);
	assert.deepEqual(
		checkToolTargets({ names: ["bash"], approvals: { bash: "exec" }, targets: { bash: "none" } }),
		[],
	);
	for (const target of ["network", "session", "ui", "subagent"]) {
		assert.deepEqual(
			checkToolTargets({ names: ["tool"], approvals: { tool: "read" }, targets: { tool: target } }),
			[],
			`${target} is a valid target kind`,
		);
	}
	assert.equal(
		checkToolTargets({ names: [], approvals: {}, targets: { read: "path" } })[0].kind,
		"tool-target-unknown",
	);
});

const cliScript = resolve("scripts/check-foundation.mjs");

function writeJsonFile(path, value) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function createCliFixture(t) {
	const root = mkdtempSync(join(tmpdir(), "openzen-foundation-cli-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));

	const schema = {
		$schema: "https://json-schema.org/draft/2020-12/schema",
		properties: { a: { type: "boolean", default: true } },
	};
	const keys = {};
	for (const [name, entry] of collectSettingsKeys(schema)) {
		keys[name] = { ...entry, reason: "fixture" };
	}

	const files = {
		schema: join(root, "packages", "coding-agent", "schemas", "settings.schema.json"),
		settingsBaseline: join(root, "scripts", "foundation", "settings-keys.json"),
		retirements: join(root, "scripts", "foundation", "settings-retirements.json"),
		sessionBaseline: join(root, "scripts", "foundation", "session-entries.json"),
		envAllowlist: join(root, "scripts", "foundation", "env-allowlist.json"),
		identityBaseline: join(root, "scripts", "foundation", "identity-baseline.json"),
		settingsManager: join(root, "packages", "coding-agent", "src", "core", "settings-manager.ts"),
		sessionVersions: join(root, "packages", "coding-agent", "src", "core", "session-versions.ts"),
		builtinTools: join(root, "packages", "coding-agent", "src", "core", "tools", "builtin-tools.ts"),
		featureSessionRegistry: join(
			root,
			"packages",
			"coding-agent",
			"src",
			"core",
			"feature-session-entries-registry.ts",
		),
		featureSessionBaseline: join(root, "scripts", "foundation", "feature-session-entries.json"),
		featureSettingsRegistry: join(
			root,
			"packages",
			"coding-agent",
			"src",
			"core",
			"feature-settings-registry.ts",
		),
	};
	writeJsonFile(files.schema, schema);
	writeJsonFile(files.settingsBaseline, { version: 1, keys });
	writeJsonFile(files.retirements, { version: 1, entries: [] });
	writeJsonFile(files.sessionBaseline, {
		version: 1,
		currentVersion: 3,
		entries: { message: { version: 3, reason: "fixture" } },
	});
	writeJsonFile(files.envAllowlist, { version: 1, names: [], computed: [] });
	writeJsonFile(files.identityBaseline, { version: 1, entries: [] });

	mkdirSync(dirname(files.settingsManager), { recursive: true });
	writeFileSync(
		files.settingsManager,
		`class SettingsManager {
	private static migrateSettings(settings: Record<string, unknown>): Settings {
		return settings as Settings;
	}
}
`,
	);
	mkdirSync(dirname(files.sessionVersions), { recursive: true });
	writeFileSync(
		files.sessionVersions,
		`export const CURRENT_SESSION_VERSION = 3;
export const SESSION_ENTRY_INTRODUCED_IN = { message: 3 } as const;
`,
	);
	mkdirSync(dirname(files.builtinTools), { recursive: true });
	writeFileSync(
		files.builtinTools,
		`export const allToolNames = new Set(["read"]);
export const BUILTIN_TOOL_APPROVALS = { read: "read" };
export const BUILTIN_TOOL_TARGETS = { read: "path" };
`,
	);
	mkdirSync(dirname(files.featureSessionRegistry), { recursive: true });
	writeFileSync(
		files.featureSessionRegistry,
		`export const FEATURE_SESSION_ENTRIES = {
	"core.job": { customType: "core.job", version: 1, migrations: [] },
} as const;
`,
	);
	writeJsonFile(files.featureSessionBaseline, {
		version: 1,
		entries: { "core.job": { version: 1, feature: "core", reason: "fixture" } },
		retired: [],
	});
	mkdirSync(dirname(files.featureSettingsRegistry), { recursive: true });
	writeFileSync(files.featureSettingsRegistry, "export const FEATURE_SETTINGS = {} as const;\n");
	return { root, files };
}

function runFoundationCli(root, args = []) {
	return spawnSync(process.execPath, [cliScript, "--root", root, ...args], { encoding: "utf8" });
}

test("foundation CLI passes on the live tree", () => {
	const result = spawnSync(process.execPath, [cliScript], { cwd: resolve("."), encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
});

test("foundation CLI rejects a new PI_ env read", (t) => {
	const { root } = createCliFixture(t);
	const source = join(root, "packages", "coding-agent", "src", "core", "leak.ts");
	writeFileSync(source, "export const leak = process.env.PI_NEW;\n");
	const result = runFoundationCli(root);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /PI_NEW/);
});

test("foundation CLI rejects an unlisted environment name", (t) => {
	const { root } = createCliFixture(t);
	const source = join(root, "packages", "coding-agent", "src", "core", "leak.ts");
	writeFileSync(source, "export const leak = process.env.SOME_NEW;\n");
	const result = runFoundationCli(root);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /env-not-openzen: .*SOME_NEW/);
});

test("foundation CLI fails cleanly on malformed environment allowlists", (t) => {
	const malformed = [
		{ name: "null allowlist", value: null },
		{ name: "null computed entry", value: { version: 1, names: [], computed: [null] } },
		{ name: "non-array computed", value: { version: 1, names: [], computed: "x" } },
		{ name: "non-array names", value: { version: 1, names: "HOME", computed: [] } },
	];
	for (const { name, value } of malformed) {
		const { root, files } = createCliFixture(t);
		writeFileSync(files.envAllowlist, `${JSON.stringify(value)}\n`);
		const settingsBefore = readFileSync(files.settingsBaseline, "utf8");
		const sessionBefore = readFileSync(files.sessionBaseline, "utf8");

		let result = runFoundationCli(root);
		assert.equal(result.status, 1, name);
		assert.match(result.stderr, /env-allowlist-invalid/, name);
		assert.doesNotMatch(result.stderr, /TypeError/, name);

		result = runFoundationCli(root, ["--json"]);
		assert.equal(result.status, 1, name);
		assert.doesNotThrow(() => JSON.parse(result.stdout), name);

		result = runFoundationCli(root, ["--update"]);
		assert.equal(result.status, 1, name);
		assert.equal(readFileSync(files.settingsBaseline, "utf8"), settingsBefore, name);
		assert.equal(readFileSync(files.sessionBaseline, "utf8"), sessionBefore, name);
	}
});

test("foundation CLI rejects a tool without a declared approval", (t) => {
	const { root, files } = createCliFixture(t);
	writeFileSync(
		files.builtinTools,
		`export const allToolNames = new Set(["read"]);\nexport const BUILTIN_TOOL_APPROVALS = {};\nexport const BUILTIN_TOOL_TARGETS = { read: "path" };\n`,
	);
	const result = runFoundationCli(root);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /tool-approval-missing: read/);
});

test("foundation CLI --update refuses new settings keys and leaves files unchanged", (t) => {
	const { root, files } = createCliFixture(t);
	const schema = {
		$schema: "https://json-schema.org/draft/2020-12/schema",
		properties: { a: { type: "boolean", default: true }, b: { type: "string" } },
	};
	writeJsonFile(files.schema, schema);
	const before = readFileSync(files.settingsBaseline, "utf8");
	const result = runFoundationCli(root, ["--update"]);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /setting-new: b/);
	assert.equal(readFileSync(files.settingsBaseline, "utf8"), before);
});

test("foundation CLI --accept-new requires a non-empty reason", (t) => {
	const { root } = createCliFixture(t);
	const result = runFoundationCli(root, ["--accept-new"]);
	assert.equal(result.status, 2);
	assert.match(result.stderr, /--accept-new requires a non-empty --reason/);
});
