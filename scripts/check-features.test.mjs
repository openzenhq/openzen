import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { validateFeatures } from "./check-features.mjs";

const PINNED = {
	senpi: "0ed4b06a232f555fa6689f95aee1dae32f7c2241",
	"oh-my-pi": "8113bb7815e0196a30e170aa09e96325844c50c0",
	pi: "b9aae35961ad04dac4eba04fd64e66678efe9d12",
};

function write(path, content) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}

function writeJson(path, value) {
	write(path, `${JSON.stringify(value, null, 2)}\n`);
}

function validManifest(id) {
	return {
		schemaVersion: 1,
		feature: id,
		title: `${id} feature`,
		status: "active",
		origin: "reference",
		registration: { replaceable: false, hidden: false },
		references: [
			{
				repo: "oh-my-pi",
				commit: PINNED["oh-my-pi"],
				paths: ["packages/coding-agent/src/tools/approval-targets.ts"],
				decision: "reuse-reference",
				license: "MIT",
				deviations: ["Node runtime and OpenZen target types"],
				adaptedPaths: ["packages/coding-agent/src/core/network-target.ts"],
				attribution: "Adapted from oh-my-pi approval target classification.",
				notes: "URL classification only.",
			},
		],
		tests: [`packages/coding-agent/test/${id}/${id}.test.ts`],
		settings: [`features.${id}.maxConcurrent`],
		sessionEntries: [`${id}.run`],
		tools: [{ name: `${id}_run`, approval: "exec", target: "subagent" }],
		commands: [`${id}-cancel`],
		jobs: [`${id}.subagent`],
	};
}

function createFixture(t, options = {}) {
	const root = mkdtempSync(join(tmpdir(), "openzen-features-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const features = options.features ?? [{ id: "task" }];
	const manifests = options.manifests ?? Object.fromEntries(features.map((feature) => [feature.id, validManifest(feature.id)]));

	const files = {
		featureIds: join(root, "packages", "coding-agent", "src", "extensions", "feature-ids.ts"),
		index: join(root, "packages", "coding-agent", "src", "extensions", "index.ts"),
		builtinTools: join(root, "packages", "coding-agent", "src", "core", "tools", "builtin-tools.ts"),
		settingsRegistry: join(root, "packages", "coding-agent", "src", "core", "feature-settings-registry.ts"),
		sessionRegistry: join(root, "packages", "coding-agent", "src", "core", "feature-session-entries-registry.ts"),
		references: join(root, "scripts", "foundation", "references.json"),
		settingsBaseline: join(root, "scripts", "foundation", "settings-keys.json"),
		sessionBaseline: join(root, "scripts", "foundation", "feature-session-entries.json"),
	};

	const ids = features.map((feature) => feature.id);
	write(
		files.featureIds,
		`export const FEATURE_IDS: ReadonlySet<string> = new Set([${ids.map((id) => JSON.stringify(id)).join(", ")}]);\n`,
	);
	write(
		files.index,
		`import type { ExtensionFactory } from "../core/extensions/types.ts";

export interface FeatureModule {
	readonly id: string;
	readonly factory: ExtensionFactory;
	readonly replaceable?: boolean;
	readonly hidden?: boolean;
}

export const featureModules: readonly FeatureModule[] = [
${features
	.map(
		(feature) =>
			`\t{ id: ${JSON.stringify(feature.id)}, factory: (() => {}) as ExtensionFactory${
				feature.replaceable ? ", replaceable: true" : ""
			}${feature.hidden ? ", hidden: true" : ""} },`,
	)
	.join("\n")}
];

export const builtInExtensions = [];
`,
	);
	write(
		files.builtinTools,
		`export const BUILTIN_TOOL_APPROVALS = { read: "read" } as const;
export const BUILTIN_TOOL_TARGETS = { read: "path" } as const;
`,
	);

	const settingsKeys = {};
	const sessionEntries = {};
	const settingsNamespaces = [];
	const sessionTypes = [];
	for (const [id, manifest] of Object.entries(manifests)) {
		for (const key of manifest.settings ?? []) {
			settingsKeys[key] = { shapeHash: "sha256:fixture", required: false, hasDefault: true, reason: "fixture" };
		}
		if ((manifest.settings ?? []).length > 0) settingsNamespaces.push(id);
		for (const customType of manifest.sessionEntries ?? []) {
			sessionEntries[customType] = { version: 1, reason: "fixture" };
			sessionTypes.push(customType);
		}
	}
	write(
		files.settingsRegistry,
		`export const FEATURE_SETTINGS = {\n${settingsNamespaces
			.map((namespace) => `\t${JSON.stringify(namespace)}: { namespace: ${JSON.stringify(namespace)} },`)
			.join("\n")}\n} as const;\n`,
	);
	write(
		files.sessionRegistry,
		`export const FEATURE_SESSION_ENTRIES = {\n${sessionTypes
			.map((customType) => `\t${JSON.stringify(customType)}: { customType: ${JSON.stringify(customType)} },`)
			.join("\n")}\n} as const;\n`,
	);
	writeJson(files.references, {
		version: 1,
		repositories: {
			senpi: { url: "https://github.com/code-yeongyu/senpi", commit: PINNED.senpi, license: "MIT" },
			"oh-my-pi": { url: "https://github.com/can1357/oh-my-pi", commit: PINNED["oh-my-pi"], license: "MIT" },
			pi: { url: "https://github.com/earendil-works/pi", commit: PINNED.pi, license: "MIT" },
		},
	});
	writeJson(files.settingsBaseline, { version: 1, keys: settingsKeys });
	writeJson(files.sessionBaseline, { version: 1, currentVersion: 1, entries: sessionEntries });

	for (const [id, manifest] of Object.entries(manifests)) {
		writeJson(join(root, "packages", "coding-agent", "src", id, "provenance.json"), manifest);
		for (const path of manifest.tests ?? []) write(join(root, path), "");
		for (const path of manifest.references.flatMap((reference) => reference.adaptedPaths ?? [])) {
			write(join(root, path), "");
		}
	}

	function writeManifest(id, mutate) {
		const manifest = structuredClone(manifests[id]);
		mutate(manifest);
		writeJson(join(root, "packages", "coding-agent", "src", id, "provenance.json"), manifest);
		return manifest;
	}

	return { root, files, writeManifest, write };
}

function kinds(result) {
	return result.problems.map((problem) => problem.kind);
}

function expectKind(result, kind) {
	assert.ok(kinds(result).includes(kind), `expected ${kind}, got ${JSON.stringify(result.problems)}`);
}

test("accepts a valid manifest and registry", (t) => {
	const { root } = createFixture(t);
	const result = validateFeatures({ root });
	assert.deepEqual(result.problems, []);
});

test("accepts a zero-feature tree with the M2 registry files present", (t) => {
	const { root } = createFixture(t, { features: [], manifests: {} });
	const result = validateFeatures({ root });
	assert.deepEqual(result.problems, []);
});

test("rejects a registered feature without a manifest", (t) => {
	const { root } = createFixture(t);
	rmSync(join(root, "packages", "coding-agent", "src", "task"), { recursive: true, force: true });
	expectKind(validateFeatures({ root }), "feature-manifest-missing");
});

test("rejects a manifest without a registry entry", (t) => {
	const { root, write } = createFixture(t);
	writeJson(join(root, "packages", "coding-agent", "src", "extra", "provenance.json"), validManifest("extra"));
	expectKind(validateFeatures({ root }), "feature-manifest-without-registry");
});

test("rejects feature ids that disagree between FEATURE_IDS and featureModules", (t) => {
	const { root, files, write } = createFixture(t);
	write(files.featureIds, 'export const FEATURE_IDS: ReadonlySet<string> = new Set(["task", "ghost"]);\n');
	expectKind(validateFeatures({ root }), "feature-ids-mismatch");
});

test("rejects an id that does not match its manifest directory", (t) => {
	const { root, writeManifest } = createFixture(t);
	writeManifest("task", (manifest) => {
		manifest.feature = "other";
	});
	expectKind(validateFeatures({ root }), "feature-directory-mismatch");
});

test("rejects a reserved feature directory", (t) => {
	const { root, write } = createFixture(t);
	writeJson(join(root, "packages", "coding-agent", "src", "core", "provenance.json"), validManifest("core"));
	expectKind(validateFeatures({ root }), "feature-reserved-name");
});

test("rejects duplicate tools across features", (t) => {
	const { root, writeManifest } = createFixture(t, { features: [{ id: "task" }, { id: "other" }] });
	writeManifest("other", (manifest) => {
		manifest.tools[0].name = "task_run";
	});
	expectKind(validateFeatures({ root }), "duplicate-tool");
});

test("rejects duplicate commands across features", (t) => {
	const { root, writeManifest } = createFixture(t, { features: [{ id: "task" }, { id: "other" }] });
	writeManifest("other", (manifest) => {
		manifest.commands[0] = "task-cancel";
	});
	expectKind(validateFeatures({ root }), "duplicate-command");
});

test("rejects duplicate settings and session entries across features", (t) => {
	const settingsFixture = createFixture(t, { features: [{ id: "task" }, { id: "other" }] });
	settingsFixture.writeManifest("other", (manifest) => {
		manifest.settings[0] = "features.task.maxConcurrent";
	});
	expectKind(validateFeatures({ root: settingsFixture.root }), "duplicate-setting");

	const sessionFixture = createFixture(t, { features: [{ id: "task" }, { id: "other" }] });
	sessionFixture.writeManifest("other", (manifest) => {
		manifest.sessionEntries[0] = "task.run";
	});
	expectKind(validateFeatures({ root: sessionFixture.root }), "duplicate-session-entry");
});

test("rejects malformed, non-hex, and non-pinned commits", (t) => {
	const short = createFixture(t);
	short.writeManifest("task", (manifest) => {
		manifest.references[0].commit = "8113bb7";
	});
	expectKind(validateFeatures({ root: short.root }), "reference-commit-invalid");

	const thirtyNine = createFixture(t);
	thirtyNine.writeManifest("task", (manifest) => {
		manifest.references[0].commit = "a".repeat(39);
	});
	expectKind(validateFeatures({ root: thirtyNine.root }), "reference-commit-invalid");

	const nonHex = createFixture(t);
	nonHex.writeManifest("task", (manifest) => {
		manifest.references[0].commit = "z".repeat(40);
	});
	expectKind(validateFeatures({ root: nonHex.root }), "reference-commit-invalid");

	const moved = createFixture(t);
	moved.writeManifest("task", (manifest) => {
		manifest.references[0].commit = "a".repeat(40);
	});
	expectKind(validateFeatures({ root: moved.root }), "reference-commit-not-pinned");

	const historical = createFixture(t);
	historical.writeManifest("task", (manifest) => {
		manifest.references[0].commit = "a".repeat(40);
		manifest.references[0].historical = true;
	});
	assert.deepEqual(validateFeatures({ root: historical.root }).problems, []);
});

test("requires deviations for non-reject reference rows", (t) => {
	const { root, writeManifest } = createFixture(t);
	writeManifest("task", (manifest) => {
		manifest.references[0].decision = "adapt-design";
		manifest.references[0].deviations = [];
		manifest.references[0].adaptedPaths = undefined;
	});
	expectKind(validateFeatures({ root }), "reference-deviations-missing");
});

test("requires adapted paths and attribution for reuse-reference rows", (t) => {
	const noPaths = createFixture(t);
	noPaths.writeManifest("task", (manifest) => {
		manifest.references[0].adaptedPaths = [];
	});
	expectKind(validateFeatures({ root: noPaths.root }), "reference-adapted-paths-missing");

	const missingPath = createFixture(t);
	missingPath.writeManifest("task", (manifest) => {
		manifest.references[0].adaptedPaths = ["packages/coding-agent/src/core/missing.ts"];
	});
	expectKind(validateFeatures({ root: missingPath.root }), "reference-adapted-path-missing");

	const noAttribution = createFixture(t);
	noAttribution.writeManifest("task", (manifest) => {
		manifest.references[0].attribution = "";
	});
	expectKind(validateFeatures({ root: noAttribution.root }), "reference-attribution-missing");
});

test("requires notes for reject and rewrite rows", (t) => {
	const rejected = createFixture(t);
	rejected.writeManifest("task", (manifest) => {
		manifest.references[0].decision = "reject";
		manifest.references[0].notes = "";
		manifest.references[0].adaptedPaths = undefined;
		manifest.references[0].attribution = undefined;
		manifest.references[0].deviations = [];
	});
	expectKind(validateFeatures({ root: rejected.root }), "reference-notes-missing");

	const rewritten = createFixture(t);
	rewritten.writeManifest("task", (manifest) => {
		manifest.references[0].decision = "rewrite-from-design";
		manifest.references[0].notes = "";
		manifest.references[0].adaptedPaths = undefined;
		manifest.references[0].attribution = undefined;
	});
	expectKind(validateFeatures({ root: rewritten.root }), "reference-notes-missing");
});

test("rejects missing test paths", (t) => {
	const { root, writeManifest } = createFixture(t);
	writeManifest("task", (manifest) => {
		manifest.tests = ["packages/coding-agent/test/task/missing.test.ts"];
	});
	expectKind(validateFeatures({ root }), "manifest-test-path-missing");
});

test("rejects settings that are absent from the reviewed baseline", (t) => {
	const { root, writeManifest } = createFixture(t);
	writeManifest("task", (manifest) => {
		manifest.settings = ["features.task.unknown"];
	});
	expectKind(validateFeatures({ root }), "setting-not-in-baseline");
});

test("rejects session entries that are absent from the reviewed baseline", (t) => {
	const { root, writeManifest } = createFixture(t);
	writeManifest("task", (manifest) => {
		manifest.sessionEntries = ["task.unknown"];
	});
	expectKind(validateFeatures({ root }), "session-entry-not-in-baseline");
});

test("rejects read and write tools with no derivable target", (t) => {
	const readFixture = createFixture(t);
	readFixture.writeManifest("task", (manifest) => {
		manifest.tools = [{ name: "task_read", approval: "read", target: "none" }];
	});
	expectKind(validateFeatures({ root: readFixture.root }), "tool-target-not-derivable");

	const writeFixture = createFixture(t);
	writeFixture.writeManifest("task", (manifest) => {
		manifest.tools = [{ name: "task_write", approval: "write", target: "none" }];
	});
	expectKind(validateFeatures({ root: writeFixture.root }), "tool-target-not-derivable");
});

test("requires hook target derivation for session and ui tools", (t) => {
	const session = createFixture(t);
	session.writeManifest("task", (manifest) => {
		manifest.tools = [{ name: "task_run", approval: "write", target: "session" }];
	});
	expectKind(validateFeatures({ root: session.root }), "tool-target-derivation-required");

	const ui = createFixture(t);
	ui.writeManifest("task", (manifest) => {
		manifest.tools = [{ name: "task_run", approval: "write", target: "ui" }];
	});
	expectKind(validateFeatures({ root: ui.root }), "tool-target-derivation-required");

	const args = createFixture(t);
	args.writeManifest("task", (manifest) => {
		manifest.tools = [{ name: "task_run", approval: "write", target: "session", targetDerivation: "args" }];
	});
	expectKind(validateFeatures({ root: args.root }), "tool-target-derivation-required");

	const hook = createFixture(t);
	hook.writeManifest("task", (manifest) => {
		manifest.tools = [{ name: "task_run", approval: "write", target: "session", targetDerivation: "hook" }];
	});
	assert.deepEqual(validateFeatures({ root: hook.root }).problems, []);

	// The requirement is about how a session/ui target is derived, not about the approval tier:
	// an exec tool with a session target still has no default args derivation.
	const exec = createFixture(t);
	exec.writeManifest("task", (manifest) => {
		manifest.tools = [{ name: "task_run", approval: "exec", target: "session" }];
	});
	expectKind(validateFeatures({ root: exec.root }), "tool-target-derivation-required");

	const execHook = createFixture(t);
	execHook.writeManifest("task", (manifest) => {
		manifest.tools = [{ name: "task_run", approval: "exec", target: "session", targetDerivation: "hook" }];
	});
	assert.deepEqual(validateFeatures({ root: execHook.root }).problems, []);
});

test("rejects an invalid target derivation", (t) => {
	const { root, writeManifest } = createFixture(t);
	writeManifest("task", (manifest) => {
		manifest.tools = [{ name: "task_run", approval: "exec", target: "none", targetDerivation: "static" }];
	});
	expectKind(validateFeatures({ root }), "tool-invalid");
});

test("rejects a command declared with a leading slash", (t) => {
	const { root, writeManifest } = createFixture(t);
	writeManifest("task", (manifest) => {
		manifest.commands = ["/task-cancel"];
	});
	expectKind(validateFeatures({ root }), "command-slash-prefix");
});

test("rejects a duplicate job kind", (t) => {
	const { root, writeManifest } = createFixture(t);
	writeManifest("task", (manifest) => {
		manifest.jobs = ["task.subagent", "task.subagent"];
	});
	expectKind(validateFeatures({ root }), "duplicate-job");
});

test("rejects a feature tool that reuses a builtin tool name", (t) => {
	const { root, writeManifest } = createFixture(t);
	writeManifest("task", (manifest) => {
		manifest.tools = [{ name: "read", approval: "read", target: "path" }];
	});
	expectKind(validateFeatures({ root }), "tool-name-reserved");
});

test("rejects invalid job kinds and namespaces", (t) => {
	const job = createFixture(t);
	job.writeManifest("task", (manifest) => {
		manifest.jobs = ["other.subagent"];
	});
	expectKind(validateFeatures({ root: job.root }), "job-kind-invalid");

	const setting = createFixture(t);
	setting.writeManifest("task", (manifest) => {
		manifest.settings = ["features.other.maxConcurrent"];
	});
	expectKind(validateFeatures({ root: setting.root }), "setting-namespace-invalid");

	const entry = createFixture(t);
	entry.writeManifest("task", (manifest) => {
		manifest.sessionEntries = ["other.run"];
	});
	expectKind(validateFeatures({ root: entry.root }), "session-entry-namespace-invalid");
});

test("requires a native rationale for native features", (t) => {
	const reference = createFixture(t);
	reference.writeManifest("task", (manifest) => {
		manifest.origin = "native";
	});
	expectKind(validateFeatures({ root: reference.root }), "manifest-native-rationale-missing");

	const native = createFixture(t);
	native.writeManifest("task", (manifest) => {
		manifest.origin = "native";
		manifest.nativeRationale = "OpenZen-native: no reference covers this behavior.";
		manifest.references = [];
	});
	assert.deepEqual(validateFeatures({ root: native.root }).problems, []);
});

test("rejects hidden status and registration that disagree", (t) => {
	const { root, writeManifest } = createFixture(t);
	writeManifest("task", (manifest) => {
		manifest.status = "hidden";
	});
	expectKind(validateFeatures({ root }), "manifest-registration-mismatch");

	const flags = createFixture(t);
	flags.writeManifest("task", (manifest) => {
		manifest.registration.replaceable = true;
	});
	expectKind(validateFeatures({ root: flags.root }), "manifest-registration-mismatch");
});

test("rejects internal and unknown reference decisions", (t) => {
	const internal = createFixture(t);
	internal.writeManifest("task", (manifest) => {
		manifest.references[0].decision = "reuse-openzen";
	});
	expectKind(validateFeatures({ root: internal.root }), "reference-invalid");

	const unknown = createFixture(t);
	unknown.writeManifest("task", (manifest) => {
		manifest.references[0].decision = "copy";
	});
	expectKind(validateFeatures({ root: unknown.root }), "reference-invalid");
});

test("rejects a feature id that collides with a core builtin tool name", (t) => {
	const { root } = createFixture(t, { features: [{ id: "read" }] });
	expectKind(validateFeatures({ root }), "feature-reserved-name");
});

test("rejects duplicate FEATURE_IDS and featureModules ids", (t) => {
	const duplicate = createFixture(t, { features: [{ id: "task" }, { id: "task" }] });
	expectKind(validateFeatures({ root: duplicate.root }), "feature-modules-invalid");
});

test("requires a session-entry baseline once a feature is registered", (t) => {
	const { root, files } = createFixture(t);
	rmSync(files.sessionBaseline, { force: true });
	expectKind(validateFeatures({ root }), "session-baseline-missing");
});

test("requires registry entries for declared settings and session entries", (t) => {
	const settingsFixture = createFixture(t);
	settingsFixture.write(
		settingsFixture.files.settingsRegistry,
		"export const FEATURE_SETTINGS = {} as const;\n",
	);
	expectKind(validateFeatures({ root: settingsFixture.root }), "settings-registry-missing");

	const sessionFixture = createFixture(t);
	sessionFixture.write(
		sessionFixture.files.sessionRegistry,
		"export const FEATURE_SESSION_ENTRIES = {} as const;\n",
	);
	expectKind(validateFeatures({ root: sessionFixture.root }), "session-entries-registry-missing");
});

test("rejects a missing reference pin file", (t) => {
	const { root, files } = createFixture(t);
	rmSync(files.references, { force: true });
	expectKind(validateFeatures({ root }), "references-missing");
});

test("rejects malformed manifests and unknown schema versions", (t) => {
	const version = createFixture(t);
	version.writeManifest("task", (manifest) => {
		manifest.schemaVersion = 2;
	});
	expectKind(validateFeatures({ root: version.root }), "manifest-schema-version");

	const malformed = createFixture(t);
	malformed.write(join(malformed.root, "packages", "coding-agent", "src", "task", "provenance.json"), "{ not json");
	expectKind(validateFeatures({ root: malformed.root }), "feature-manifest-json-invalid");
});

test("checks reference checkout paths when OPENZEN_REFERENCE_ROOT is supplied", (t) => {
	const { root } = createFixture(t);
	const referenceRoot = mkdtempSync(join(tmpdir(), "openzen-reference-"));
	t.after(() => rmSync(referenceRoot, { recursive: true, force: true }));
	const repo = join(referenceRoot, "oh-my-pi");
	write(join(repo, ".git", "HEAD"), `${PINNED["oh-my-pi"]}\n`);
	write(join(repo, "packages", "coding-agent", "src", "tools", "approval-targets.ts"), "");

	let result = validateFeatures({ root, referenceRoot });
	assert.deepEqual(result.problems, []);

	rmSync(join(repo, "packages", "coding-agent", "src", "tools", "approval-targets.ts"));
	result = validateFeatures({ root, referenceRoot });
	expectKind(result, "reference-path-missing");

	write(join(repo, ".git", "HEAD"), `${"b".repeat(40)}\n`);
	result = validateFeatures({ root, referenceRoot });
	assert.deepEqual(result.problems, []);
	assert.ok(result.warnings.some((warning) => warning.includes("HEAD")));
});

test("resolves a packed ref HEAD for reference path checks", (t) => {
	const { root } = createFixture(t);
	const referenceRoot = mkdtempSync(join(tmpdir(), "openzen-reference-"));
	t.after(() => rmSync(referenceRoot, { recursive: true, force: true }));
	const repo = join(referenceRoot, "oh-my-pi");
	const referencePath = join(repo, "packages", "coding-agent", "src", "tools", "approval-targets.ts");
	write(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
	write(
		join(repo, ".git", "packed-refs"),
		`# pack-refs with: peeled fully-peeled sorted\n${PINNED["oh-my-pi"]} refs/heads/main\n`,
	);
	write(referencePath, "");

	let result = validateFeatures({ root, referenceRoot });
	assert.deepEqual(result.problems, []);
	assert.ok(!result.warnings.some((warning) => warning.includes("no readable HEAD")));

	rmSync(referencePath);
	result = validateFeatures({ root, referenceRoot });
	expectKind(result, "reference-path-missing");
});
