import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import {
	collectEnvAccesses,
	collectIdentifierNames,
	collectPackageSourceFiles,
	collectStringLiterals,
	openSourceProgram,
} from "./lib/ts-scan.mjs";

const source = [
	"const a = process.env.PI_OFFLINE;",
	'process.env.PI_WRITE = "1";',
	"const env: Record<string, string> = {};",
	'env.PI_SESSION_ID = "s";',
	"const b = process.env[ENV_DIR];",
	'const c = getProviderEnvValue("PI_CACHE_RETENTION");',
	"const { PI_PACKAGE_DIR: _, ...rest } = process.env;",
	"const d = globalThis.process.env.PI_GLOBAL;",
	'const e = process["env"].PI_BRACKET_ENV;',
	'const f = process.env["ProgramFiles(x86)"];',
	"const i = process.env[`HOME`];",
	'if (name.startsWith("PI_")) {}',
	'const g = "PI_" + suffix;',
	'if ("PI_X" in env) {}',
	"const h = `PI_${suffix}`;",
].join("\n");

test("collects env accesses, string literals, and identifiers from TypeScript source", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-ts-scan-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const file = join(root, "packages", "coding-agent", "src", "a.ts");
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, source);

	const program = openSourceProgram({ root, files: [file] });
	try {
		const sourceFile = program.getSourceFile(file);
		const accesses = collectEnvAccesses(sourceFile);
		const literals = collectStringLiterals(sourceFile);
		const identifiers = collectIdentifierNames(sourceFile);

		assert.deepEqual(
			accesses.map(({ name, computed, write }) => ({ name, computed, write })),
			[
				{ name: "PI_OFFLINE", computed: false, write: false },
				{ name: "PI_WRITE", computed: false, write: true },
				{ name: "PI_SESSION_ID", computed: false, write: true },
				{ name: null, computed: true, write: false },
				{ name: "PI_PACKAGE_DIR", computed: false, write: false },
				{ name: "PI_GLOBAL", computed: false, write: false },
				{ name: "PI_BRACKET_ENV", computed: false, write: false },
				{ name: "ProgramFiles(x86)", computed: false, write: false },
				{ name: "HOME", computed: false, write: false },
			],
		);
		assert.deepEqual(
			literals
				.filter((item) => item.text.startsWith("PI_"))
				.map((item) => `${item.text}:${item.kind}`),
			["PI_CACHE_RETENTION:string", "PI_:string", "PI_:string", "PI_X:string", "PI_:template-head"],
		);
		assert.ok(identifiers.has("getProviderEnvValue"));
	} finally {
		program.close();
	}
});

test("does not treat destructuring declarations without an initializer as env access", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-ts-scan-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const file = join(root, "packages", "a", "src", "loop.ts");
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, "for (const { PI_LOOP } of items) { console.log(PI_LOOP); }");

	const program = openSourceProgram({ root, files: [file] });
	try {
		assert.deepEqual(collectEnvAccesses(program.getSourceFile(file)), []);
	} finally {
		program.close();
	}
});

test("collects package source files recursively and skips declarations and ignored directories", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-ts-scan-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const files = {
		"packages/a/src/x.ts": "export {};",
		"packages/a/src/nested/y.ts": "export {};",
		"packages/a/src/z.d.ts": "export {};",
		"packages/a/src/dist/ignored.ts": "export {};",
		"packages/a/test/not-src.ts": "export {};",
		"packages/b/package.json": "{}",
	};
	for (const [path, contents] of Object.entries(files)) {
		const fullPath = join(root, path);
		await mkdir(dirname(fullPath), { recursive: true });
		await writeFile(fullPath, contents);
	}

	assert.deepEqual(
		collectPackageSourceFiles(root).map((file) => relative(root, file).replaceAll("\\", "/")),
		["packages/a/src/nested/y.ts", "packages/a/src/x.ts"],
	);
});
