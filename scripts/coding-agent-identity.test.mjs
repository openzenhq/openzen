import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { collectIdentityViolations, loadCodingAgentIdentity } from "./coding-agent-identity.mjs";

const identityScript = fileURLToPath(new URL("./coding-agent-identity.mjs", import.meta.url));

async function fixture(t, files) {
	const root = await mkdtemp(join(tmpdir(), "pi-identity-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	for (const [path, contents] of Object.entries(files)) {
		const fullPath = join(root, path);
		await mkdir(dirname(fullPath), { recursive: true });
		await writeFile(fullPath, contents);
	}
	return root;
}

test("rejects PI_ namespace reads, writes, dynamic lookups, prefix checks, and bundler defines", async (t) => {
	const root = await fixture(t, {
		"packages/coding-agent/src/a.ts": [
			"const x = process.env.PI_OFFLINE;",
			'process.env.PI_WRITE = "1";',
			"const env: Record<string, string> = {};",
			'env.PI_SESSION_ID = "s";',
			'getProviderEnvValue("PI_CACHE_RETENTION");',
			'if (name.startsWith("PI_")) {}',
			'if ("PI_IN_ENV" in env) {}',
			'const joined = "PI_" + suffix;',
			'const multi = "PI_FIRST PI_SECOND" + suffix;',
			"const templated = `PI_${suffix}`;",
			"const spans = `head ${a} PI_MIDDLE ${b} PI_TAIL`;",
			'process.env["PI_BRACKET"];',
			'console.error("Error: PI_STARTUP_BENCHMARK only supports interactive mode");',
			"declare const PI_BUNDLED_NODE: boolean;",
			"const ok = PI_AI_VERSION;",
		].join("\n"),
	});

	const violations = collectIdentityViolations({ root });
	assert.deepEqual(
		violations.map(({ kind, token }) => ({ kind, token })),
		[
			{ kind: "env-read", token: "PI_OFFLINE" },
			{ kind: "env-write", token: "PI_WRITE" },
			{ kind: "env-write", token: "PI_SESSION_ID" },
			{ kind: "dynamic-lookup", token: "PI_CACHE_RETENTION" },
			{ kind: "prefix-check", token: "PI_" },
			{ kind: "dynamic-lookup", token: "PI_IN_ENV" },
			{ kind: "dynamic-lookup", token: "PI_" },
			{ kind: "dynamic-lookup", token: "PI_FIRST" },
			{ kind: "dynamic-lookup", token: "PI_SECOND" },
			{ kind: "dynamic-lookup", token: "PI_" },
			{ kind: "dynamic-lookup", token: "PI_MIDDLE" },
			{ kind: "dynamic-lookup", token: "PI_TAIL" },
			{ kind: "env-read", token: "PI_BRACKET" },
			{ kind: "bundler-define", token: "PI_BUNDLED_NODE" },
		],
	);
	assert.equal(violations[0].file, "packages/coding-agent/src/a.ts");
	assert.equal(violations.some((v) => v.token.includes("STARTUP_BENCHMARK")), false);
});

test("accepts deleting inherited pi markers but not reading or assigning them", async (t) => {
	const root = await fixture(t, {
		"packages/coding-agent/src/a.ts": [
			"delete process.env.PI_CODING_AGENT;",
			"const env: Record<string, string> = {};",
			"delete env.PI_SESSION_ID;",
			"const read = process.env.PI_MODEL;",
		].join("\n"),
	});

	assert.deepEqual(
		collectIdentityViolations({ root }).map(({ kind, token }) => ({ kind, token })),
		[{ kind: "env-read", token: "PI_MODEL" }],
	);
});

test("accepts the permanent PI_ allowlist", async (t) => {
	const root = await fixture(t, {
		"packages/coding-agent/src/a.ts": [
			"const version = process.env.PI_AI_VERSION;",
			'getProviderEnvValue("PI_AI_VERSION");',
			"const attribution = PI_ATTRIBUTION;",
		].join("\n"),
	});

	assert.deepEqual(collectIdentityViolations({ root }), []);
});

test("rejects Pi branding in public contract pages and earendil URLs in source", async (t) => {
	const page = [
		"curl -fsSL https://pi.dev/install.sh | sh",
		"configuration lives in ~/.pi/agent/",
		"a bare `.pi` directory",
		"github:earendil-works/pi/tree/main",
		"npm install -g @earendil-works/pi-coding-agent",
		"api.pipeline is not a config dir",
	].join("\n");
	const url = 'const url = "https://github.com/earendil-works/pi/blob/main/x.md";';
	const bareUrl = 'const bare = "https://github.com/earendil-works";';
	const root = await fixture(t, {
		"packages/coding-agent/docs/quickstart.md": page,
		"packages/coding-agent/docs/usage.md": page,
		"packages/coding-agent/src/m.ts": `${url}\n${bareUrl}\nimport "@earendil-works/pi-coding-agent";`,
		"packages/ai/src/utils/identity.ts": `${url}\n${bareUrl}`,
	});

	const violations = collectIdentityViolations({ root });
	const byFile = (file) => violations.filter((item) => item.file === file);
	assert.deepEqual(
		byFile("packages/coding-agent/docs/quickstart.md")
			.filter((item) => item.kind === "public-doc")
			.map((item) => item.token)
			.sort(),
		[".pi", ".pi", "earendil-works/pi", "earendil-works/pi", "pi.dev"],
	);
	assert.deepEqual(byFile("packages/coding-agent/docs/usage.md"), []);
	assert.deepEqual(
		byFile("packages/coding-agent/src/m.ts").map(({ kind, token }) => ({ kind, token })),
		[
			{ kind: "earendil-url", token: "earendil-works" },
			{ kind: "earendil-url", token: "earendil-works" },
		],
	);
	assert.deepEqual(byFile("packages/ai/src/utils/identity.ts"), []);
});

test("CLI checks and maintains the identity baseline", async (t) => {
	const original = "const x = process.env.PI_OFFLINE;";
	const root = await fixture(t, {
		"packages/coding-agent/src/a.ts": original,
	});
	const sourcePath = join(root, "packages/coding-agent/src/a.ts");
	const baselinePath = join(root, "scripts", "foundation", "identity-baseline.json");
	const run = (...args) =>
		spawnSync(process.execPath, [identityScript, "--root", root, ...args], { encoding: "utf8" });

	let result = run("--accept-new", "--reason", "test baseline");
	assert.equal(result.status, 0, result.stderr);
	let baseline = JSON.parse(await readFile(baselinePath, "utf8"));
	assert.deepEqual(
		baseline.entries.map(({ key }) => key),
		["packages/coding-agent/src/a.ts|env-read|PI_OFFLINE"],
	);
	assert.equal(baseline.entries[0].reason, "test baseline");

	result = run("--json");
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(JSON.parse(result.stdout), { fresh: [], stale: [], blocked: [] });

	await writeFile(sourcePath, `${original}\nprocess.env.PI_OFFLINE;`);
	result = run();
	assert.equal(result.status, 1);
	const before = await readFile(baselinePath, "utf8");
	result = run("--update");
	assert.equal(result.status, 1);
	assert.equal(await readFile(baselinePath, "utf8"), before);
	result = run("--accept-new");
	assert.equal(result.status, 2);
	result = run("--update", "--accept-new", "--reason", "both");
	assert.equal(result.status, 2);
	result = run("--accept-new", "--reason", "second line");
	assert.equal(result.status, 0, result.stderr);
	baseline = JSON.parse(await readFile(baselinePath, "utf8"));
	assert.equal(baseline.entries[0].count, 2);
	assert.equal(baseline.entries[0].reason, "second line");

	const newFile = join(root, "packages/coding-agent/src/b.ts");
	await writeFile(newFile, "process.env.PI_OFFLINE;");
	const beforeNewFile = await readFile(baselinePath, "utf8");
	result = run("--update");
	assert.equal(result.status, 1);
	assert.equal(await readFile(baselinePath, "utf8"), beforeNewFile);
	await rm(newFile);

	await writeFile(sourcePath, original);
	result = run();
	assert.equal(result.status, 1);
	result = run("--update");
	assert.equal(result.status, 0, result.stderr);
	baseline = JSON.parse(await readFile(baselinePath, "utf8"));
	assert.equal(baseline.entries[0].count, 1);
	assert.equal(run().status, 0);
});

test("validates piConfig name and configDir as required identity inputs", async (t) => {
	const root = await fixture(t, {
		"package.json": JSON.stringify({ name: "openzen", piConfig: { name: "OpenZen", configDir: ".openzen" } }),
	});

	assert.deepEqual(loadCodingAgentIdentity(root), {
		packageName: "openzen",
		appName: "OpenZen",
		configDir: ".openzen",
		agentDirEnv: "OPENZEN_CODING_AGENT_DIR",
	});
});

test("accepts names that form valid environment-variable prefixes", async (t) => {
	const cases = [
		["Open_Zen", "OPEN_ZEN_CODING_AGENT_DIR"],
		["openzen_2", "OPENZEN_2_CODING_AGENT_DIR"],
		["openzen_", "OPENZEN__CODING_AGENT_DIR"],
	];
	for (const [appName, agentDirEnv] of cases) {
		const root = await fixture(t, {
			"package.json": JSON.stringify({ name: "openzen", piConfig: { name: appName, configDir: ".openzen" } }),
		});
		assert.equal(loadCodingAgentIdentity(root).agentDirEnv, agentDirEnv, appName);
	}
});

test("rejects missing or unsafe piConfig values", async (t) => {
	const cases = [
		["missing piConfig", { name: "pi" }],
		["missing name", { name: "pi", piConfig: { configDir: ".openzen" } }],
		["missing configDir", { name: "pi", piConfig: { name: "openzen" } }],
		["empty name", { name: "pi", piConfig: { name: "", configDir: ".openzen" } }],
		["empty configDir", { name: "pi", piConfig: { name: "openzen", configDir: "" } }],
		["numeric name", { name: "pi", piConfig: { name: 42, configDir: ".openzen" } }],
		["dot name", { name: "pi", piConfig: { name: ".", configDir: ".openzen" } }],
		["dot-dot configDir", { name: "pi", piConfig: { name: "openzen", configDir: ".." } }],
		["separator in name", { name: "pi", piConfig: { name: "open/zen", configDir: ".openzen" } }],
		["backslash in configDir", { name: "pi", piConfig: { name: "openzen", configDir: "a\\b" } }],
		["absolute configDir", { name: "pi", piConfig: { name: "openzen", configDir: "/etc/openzen" } }],
		["windows absolute configDir", { name: "pi", piConfig: { name: "openzen", configDir: "C:\\openzen" } }],
		["whitespace in name", { name: "pi", piConfig: { name: "open zen", configDir: ".openzen" } }],
		["reserved character in configDir", { name: "pi", piConfig: { name: "openzen", configDir: "bad*dir" } }],
		["drive-relative configDir", { name: "pi", piConfig: { name: "openzen", configDir: "C:openzen" } }],
		["trailing dot", { name: "pi", piConfig: { name: "openzen", configDir: "openzen." } }],
		["numeric string name", { name: "pi", piConfig: { name: "42", configDir: ".openzen" } }],
		["leading digit", { name: "pi", piConfig: { name: "42zen", configDir: ".openzen" } }],
		["hyphen in name", { name: "pi", piConfig: { name: "open-zen", configDir: ".openzen" } }],
		["leading hyphen", { name: "pi", piConfig: { name: "-openzen", configDir: ".openzen" } }],
		["trailing hyphen", { name: "pi", piConfig: { name: "openzen-", configDir: ".openzen" } }],
	];
	for (const [label, manifest] of cases) {
		const root = await fixture(t, { "package.json": JSON.stringify(manifest) });
		assert.throws(() => loadCodingAgentIdentity(root), /piConfig/, label);
	}
});

test("fails directly when the package manifest cannot be read", async (t) => {
	const root = await fixture(t, {});

	assert.throws(() => loadCodingAgentIdentity(root), /cannot read/);
});

test("rejects PI_BUNDLED_NODE in the bundler script as a standalone word", async (t) => {
	const root = await fixture(t, {
		"scripts/build-coding-agent-bundle.mjs": [
			"const define = PI_BUNDLED_NODE;",
			"const allowed = PI_BUNDLED_NODE_EXTRA;",
		].join("\n"),
	});

	assert.deepEqual(
		collectIdentityViolations({ root }).map(({ file, line, kind, token }) => ({ file, line, kind, token })),
		[{ file: "scripts/build-coding-agent-bundle.mjs", line: 1, kind: "bundler-define", token: "PI_BUNDLED_NODE" }],
	);
});
