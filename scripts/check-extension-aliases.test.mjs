import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkExtensionAliases } from "./check-extension-aliases.mjs";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

async function fixture(t, source) {
	const root = await mkdtemp(join(tmpdir(), "pi-aliases-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const file = join(root, "packages", "app", "src", "main.ts");
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, source);
	return root;
}

function specifiers(violations) {
	return violations.map(({ specifier }) => specifier);
}

test("rejects static, type, dynamic, and require imports of upstream scopes", async (t) => {
	const root = await fixture(
		t,
		[
			'import { x } from "@earendil-works/pi-ai";',
			'import type { T } from "@earendil-works/pi-tui";',
			'const m = await import("@mariozechner/pi-agent-core");',
			'const r = require("@earendil-works/pi-coding-agent");',
		].join("\n"),
	);

	assert.deepEqual(specifiers(checkExtensionAliases({ root })), [
		"@earendil-works/pi-ai",
		"@earendil-works/pi-tui",
		"@mariozechner/pi-agent-core",
		"@earendil-works/pi-coding-agent",
	]);
});

test("ignores comments, URLs, internal imports, and relative imports", async (t) => {
	const root = await fixture(
		t,
		[
			'// import { x } from "@earendil-works/pi-ai";',
			'const url = "https://github.com/earendil-works/pi";',
			'import { y } from "@openzenhq/pi-ai";',
			'import { z } from "./local.ts";',
		].join("\n"),
	);

	assert.deepEqual(checkExtensionAliases({ root }), []);
});

test("reports the import position", async (t) => {
	const root = await fixture(t, 'const before = 1;\nimport { x } from "@earendil-works/pi-ai";\n');

	assert.deepEqual(
		checkExtensionAliases({ root }).map(({ file, line, column }) => ({ file, line, column })),
		[{ file: "packages/app/src/main.ts", line: 2, column: 19 }],
	);
});

test("the repository source only reaches upstream scopes through the alias registry", () => {
	assert.deepEqual(checkExtensionAliases({ root: repositoryRoot }), []);
});
