import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkTuiBoundary } from "./check-tui-boundary.mjs";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));
const scriptPath = join(repositoryRoot, "scripts", "check-tui-boundary.mjs");
const allowlistPath = join("scripts", "foundation", "tui-boundary-allowlist.json");

async function fixture(t, files) {
	const root = await mkdtemp(join(tmpdir(), "pi-tui-boundary-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	for (const [relativeFile, source] of Object.entries(files)) {
		const file = join(root, ...relativeFile.split("/"));
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, source);
	}
	return root;
}

function specifiers(violations) {
	return violations.map(({ specifier }) => specifier);
}

async function readAllowlist(root) {
	return JSON.parse(await readFile(join(root, allowlistPath), "utf8"));
}

function runUpdate(root) {
	return spawnSync(process.execPath, [scriptPath, "--root", root, "--update"], { encoding: "utf8" });
}

test("rejects coding-agent imports from tui/src", async (t) => {
	const root = await fixture(t, {
		"packages/tui/src/app/bad.ts": 'import { x } from "../../coding-agent/src/core/agent-session.ts";\n',
	});

	const result = checkTuiBoundary(root);

	assert.equal(result.ok, false);
	assert.deepEqual(result.violations, [
		{
			file: "packages/tui/src/app/bad.ts",
			line: 1,
			column: 19,
			specifier: "../../coding-agent/src/core/agent-session.ts",
		},
	]);
});

test("rejects domain imports from tui/src/app", async (t) => {
	const root = await fixture(t, {
		"packages/tui/src/app/domain.ts": [
			'import { AgentSession } from "../../../agent/src/core/agent-session.ts";',
			'import { SettingsManager } from "../../../agent/src/core/settings-manager.ts";',
			'import { SessionManager } from "../../../agent/src/core/session-manager.ts";',
			'import { read } from "../../../agent/src/core/read.ts";',
			'import { session } from "openzen/session";',
			"",
		].join("\n"),
	});

	const result = checkTuiBoundary(root);

	assert.equal(result.ok, false);
	assert.deepEqual(specifiers(result.violations), [
		"../../../agent/src/core/agent-session.ts",
		"../../../agent/src/core/settings-manager.ts",
		"../../../agent/src/core/session-manager.ts",
		"../../../agent/src/core/read.ts",
		"openzen/session",
	]);
});

test("rejects domain imports from tui/src outside app", async (t) => {
	const root = await fixture(t, {
		"packages/tui/src/domain.ts": 'import { AgentSession } from "../../../agent/src/core/agent-session.ts";\n',
	});

	const result = checkTuiBoundary(root);

	assert.equal(result.ok, false);
	assert.deepEqual(specifiers(result.violations), ["../../../agent/src/core/agent-session.ts"]);
});

test("rejects domain imports from presentation", async (t) => {
	const root = await fixture(t, {
		"packages/coding-agent/src/modes/interactive/presentation/legacy.ts": [
			'import { AgentSession } from "../../../core/agent-session.ts";',
			'import { settings } from "../../../core/settings-manager.ts";',
			'import { session } from "../../../core/session-manager.ts";',
			'import { theme } from "../../theme/theme.ts";',
			'import { read } from "../../../core/read.ts";',
			"",
		].join("\n"),
	});

	const result = checkTuiBoundary(root);

	assert.equal(result.ok, false);
	assert.deepEqual(specifiers(result.violations), [
		"../../../core/agent-session.ts",
		"../../../core/settings-manager.ts",
		"../../../core/session-manager.ts",
		"../../../core/read.ts",
	]);
});

test("allowlisted legacy presentation violations pass", async (t) => {
	const file = "packages/coding-agent/src/modes/interactive/presentation/legacy.ts";
	const specifier = "../../../core/agent-session.ts";
	const root = await fixture(t, {
		[file]: `import { AgentSession } from "${specifier}";\n`,
	});

	const result = checkTuiBoundary(root, {
		version: 1,
		entries: [{ file, specifier, reason: "phase 3 migration" }],
	});

	assert.deepEqual(result, { ok: true, violations: [] });
});

test("the allowlist cannot suppress tui/app violations", async (t) => {
	const file = "packages/tui/src/app/bad.ts";
	const specifier = "../../coding-agent/src/core/agent-session.ts";
	const root = await fixture(t, {
		[file]: `import { AgentSession } from "${specifier}";\n`,
	});

	const result = checkTuiBoundary(root, {
		version: 1,
		entries: [{ file, specifier, reason: "not a legacy presentation violation" }],
	});

	assert.equal(result.ok, false);
	assert.deepEqual(specifiers(result.violations), [specifier]);
});

test("update shrinks the allowlist and refuses new violations", async (t) => {
	const legacyFile = "packages/coding-agent/src/modes/interactive/presentation/legacy.ts";
	const removedFile = "packages/coding-agent/src/modes/interactive/presentation/removed.ts";
	const allowedSpecifier = "../../../core/agent-session.ts";
	const root = await fixture(t, {
		[legacyFile]: `import { AgentSession } from "${allowedSpecifier}";\n`,
		[removedFile]: 'import { theme } from "../../theme/theme.ts";\n',
		[allowlistPath]: `${JSON.stringify(
			{
				version: 1,
				entries: [
					{ file: legacyFile, specifier: allowedSpecifier, reason: "phase 3 migration" },
					{ file: removedFile, specifier: "../../../core/session-manager.ts", reason: "stale" },
				],
			},
			null,
			2,
		)}\n`,
	});

	const first = runUpdate(root);
	assert.equal(first.status, 0, first.stderr);
	assert.deepEqual(await readAllowlist(root), {
		version: 1,
		entries: [{ file: legacyFile, specifier: allowedSpecifier, reason: "phase 3 migration" }],
	});

	await mkdir(join(root, "packages", "tui", "src", "app"), { recursive: true });
	await writeFile(
		join(root, "packages", "tui", "src", "app", "new.ts"),
		'import { x } from "../../coding-agent/src/core/agent-session.ts";\n',
	);
	const second = runUpdate(root);
	assert.equal(second.status, 1);
	assert.match(second.stderr, /coding-agent\/src\/core\/agent-session\.ts/);
	assert.deepEqual(await readAllowlist(root), {
		version: 1,
		entries: [{ file: legacyFile, specifier: allowedSpecifier, reason: "phase 3 migration" }],
	});
});

test("ignores comments, URLs, internal packages, and non-domain relative imports", async (t) => {
	const root = await fixture(t, {
		"packages/tui/src/app/clean.ts": [
			'// import { x } from "../../../coding-agent/src/core/agent-session.ts";',
			'const url = "https://github.com/openzenhq/openzen/tree/main/packages/coding-agent";',
			'import { local } from "./local.ts";',
			'import { theme } from "@openzenhq/pi-tui";',
			'import { readFile } from "node:fs";',
			"",
		].join("\n"),
	});

	assert.deepEqual(checkTuiBoundary(root), { ok: true, violations: [] });
});

test("scans static, type, re-export, dynamic import, and require specifiers", async (t) => {
	const root = await fixture(t, {
		"packages/tui/src/imports.ts": [
			'import { a } from "../../coding-agent/src/core/agent-session.ts";',
			'export { b } from "../../coding-agent/src/core/settings-manager.ts";',
			'import type { C } from "../../coding-agent/src/core/session-manager.ts";',
			'const d = await import("../../coding-agent/src/core/tool.ts");',
			'const e = require("../../coding-agent/src/core/read.ts");',
			"",
		].join("\n"),
	});

	assert.deepEqual(specifiers(checkTuiBoundary(root).violations), [
		"../../coding-agent/src/core/agent-session.ts",
		"../../coding-agent/src/core/settings-manager.ts",
		"../../coding-agent/src/core/session-manager.ts",
		"../../coding-agent/src/core/tool.ts",
		"../../coding-agent/src/core/read.ts",
	]);
});

test("the repository source honors the boundary", () => {
	assert.deepEqual(checkTuiBoundary(repositoryRoot, { version: 1, entries: [] }), {
		ok: true,
		violations: [],
	});
});
