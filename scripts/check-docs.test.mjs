import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkDocs } from "./check-docs.mjs";
import { PUBLIC_CONTRACT_PAGES } from "./lib/public-pages.mjs";

const docsScript = fileURLToPath(new URL("./check-docs.mjs", import.meta.url));

function publicPageFiles(omit = []) {
	return Object.fromEntries(
		PUBLIC_CONTRACT_PAGES.filter((page) => !omit.includes(page)).map((page) => [
			`packages/coding-agent/docs/${page}`,
			`# ${page.replace(/\.md$/, "").replaceAll("-", " ")}`,
		]),
	);
}

function publicNavigation() {
	return PUBLIC_CONTRACT_PAGES.map((page) => ({
		title: page.replace(/\.md$/, "").replaceAll("-", " "),
		path: page,
	}));
}

async function fixture(t, files) {
	const root = await mkdtemp(join(tmpdir(), "pi-docs-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	for (const [path, contents] of Object.entries(files)) {
		const fullPath = join(root, path);
		await mkdir(dirname(fullPath), { recursive: true });
		await writeFile(fullPath, contents);
	}
	return root;
}

test("reports unlisted pages, broken relative links, and missing redirect targets", async (t) => {
	const root = await fixture(t, {
		...publicPageFiles(),
		"packages/coding-agent/docs/docs.json": JSON.stringify({
			navigation: [{ title: "Home", items: [{ title: "A", path: "a.md" }, ...publicNavigation()] }],
			redirects: [{ from: "old.md", to: "c.md" }],
		}),
		"packages/coding-agent/docs/a.md": [
			"[missing](missing.md)",
			"[ok](b.md)",
			"[web](https://example.com)",
			"[anchor](#section)",
			"[absolute](/docs/index)",
			"[mail](mailto:test@example.com)",
		].join("\n"),
		"packages/coding-agent/docs/b.md": "# B",
	});

	assert.deepEqual(
		checkDocs({ root }).map(({ kind, detail }) => ({ kind, detail })),
		[
			{ kind: "unlisted", detail: "b.md" },
			{ kind: "broken-link", detail: "missing.md" },
			{ kind: "redirect-target", detail: "c.md" },
		],
	);
});

test("reports duplicate navigation paths and missing navigation targets", async (t) => {
	const root = await fixture(t, {
		...publicPageFiles(),
		"packages/coding-agent/docs/docs.json": JSON.stringify({
			navigation: [
				{
					title: "Home",
					items: [
						{ title: "A", path: "a.md" },
						{ title: "A again", path: "a.md" },
						{ title: "Missing", path: "missing.md" },
						...publicNavigation(),
					],
				},
			],
			redirects: [],
		}),
		"packages/coding-agent/docs/a.md": "# A",
	});

	assert.deepEqual(
		checkDocs({ root }).map(({ kind, detail }) => ({ kind, detail })),
		[
			{ kind: "duplicate-path", detail: "a.md" },
			{ kind: "missing-target", detail: "missing.md" },
		],
	);
});

test("checks docs brand debt and maintains a shrink-only baseline", async (t) => {
	const docs = {
		...publicPageFiles(),
		"packages/coding-agent/docs/docs.json": JSON.stringify({
			navigation: [
				{
					title: "Home",
					items: [
						{ title: "Quickstart", path: "quickstart.md" },
						{ title: "Configure Pi", path: "configuration.md" },
						...publicNavigation().filter(
							(item) => item.path !== "quickstart.md" && item.path !== "configuration.md",
						),
					],
				},
			],
			redirects: [],
		}),
		"packages/coding-agent/docs/quickstart.md": "# Pi Quickstart",
		"packages/coding-agent/docs/configuration.md": [
			"# Configuration",
			"",
			"```json",
			'{"$schema":"https://pi.dev/schemas/x.json"}',
			"```",
		].join("\n"),
	};
	const root = await fixture(t, docs);
	const baselinePath = join(root, "scripts", "foundation", "docs-baseline.json");
	const run = (...args) =>
		spawnSync(process.execPath, [docsScript, "--root", root, ...args], { encoding: "utf8" });

	assert.deepEqual(
		checkDocs({ root })
			.map(({ kind, detail }) => `${kind}:${detail}`)
			.sort(),
		["pi-title:Configure Pi", "pi-title:Pi Quickstart", "schema-pi-dev:pi.dev"],
	);

	let result = run("--accept-new", "--reason", "docs debt");
	assert.equal(result.status, 0, result.stderr);
	let baseline = JSON.parse(await readFile(baselinePath, "utf8"));
	assert.equal(baseline.entries.length, 3);
	assert.ok(baseline.entries.every((entry) => entry.reason === "docs debt"));

	result = run("--json");
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(Object.keys(JSON.parse(result.stdout)).sort(), ["blocked", "fresh", "stale", "structural"]);

	await writeFile(join(root, "packages/coding-agent/docs/quickstart.md"), "# Pi Guide");
	const before = await readFile(baselinePath, "utf8");
	result = run("--update");
	assert.equal(result.status, 1);
	assert.equal(await readFile(baselinePath, "utf8"), before);
	result = run("--accept-new");
	assert.equal(result.status, 2);
	result = run("--accept-new", "--reason", "new title");
	assert.equal(result.status, 0, result.stderr);
	baseline = JSON.parse(await readFile(baselinePath, "utf8"));
	assert.equal(baseline.entries.find((entry) => entry.key.endsWith("|pi-title|Pi Guide")).reason, "new title");
	assert.equal(baseline.entries.some((entry) => entry.key.endsWith("|pi-title|Pi Quickstart")), false);

	await writeFile(join(root, "packages/coding-agent/docs/quickstart.md"), "# Quickstart");
	result = run("--update");
	assert.equal(result.status, 0, result.stderr);
	baseline = JSON.parse(await readFile(baselinePath, "utf8"));
	assert.equal(baseline.entries.some((entry) => entry.key.endsWith("|pi-title|Pi Guide")), false);

	await writeFile(join(root, "packages/coding-agent/docs/unlisted.md"), "# Unlisted");
	const beforeStructural = await readFile(baselinePath, "utf8");
	result = run("--update");
	assert.equal(result.status, 1);
	assert.equal(await readFile(baselinePath, "utf8"), beforeStructural);
	result = run("--accept-new", "--reason", "should not write");
	assert.equal(result.status, 1);
	assert.equal(await readFile(baselinePath, "utf8"), beforeStructural);
});

test("reports a public contract page that disappears from the tree", async (t) => {
	const root = await fixture(t, {
		...publicPageFiles(["security.md"]),
		"packages/coding-agent/docs/docs.json": JSON.stringify({
			navigation: [{ title: "Home", items: publicNavigation().filter((item) => item.path !== "security.md") }],
			redirects: [],
		}),
	});

	assert.deepEqual(
		checkDocs({ root }).map(({ kind, detail }) => ({ kind, detail })),
		[{ kind: "public-page-missing", detail: "security.md" }],
	);
});

test("CLI exits 1 on problems and on an unparseable docs.json", async (t) => {
	const clean = await fixture(t, {
		...publicPageFiles(),
		"packages/coding-agent/docs/docs.json": JSON.stringify({
			navigation: [{ title: "Home", items: [{ title: "A", path: "a.md" }, ...publicNavigation()] }],
			redirects: [],
		}),
		"packages/coding-agent/docs/a.md": "# A",
	});
	let result = spawnSync(process.execPath, [docsScript, "--root", clean], { encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);

	const broken = await fixture(t, {
		...publicPageFiles(),
		"packages/coding-agent/docs/docs.json": JSON.stringify({
			navigation: [{ title: "Home", items: [{ title: "A", path: "a.md" }, ...publicNavigation()] }],
			redirects: [],
		}),
		"packages/coding-agent/docs/a.md": "# A",
		"packages/coding-agent/docs/b.md": "# B",
	});
	result = spawnSync(process.execPath, [docsScript, "--root", broken], { encoding: "utf8" });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /unlisted/);

	const invalid = await fixture(t, {
		"packages/coding-agent/docs/docs.json": "{",
	});
	result = spawnSync(process.execPath, [docsScript, "--root", invalid], { encoding: "utf8" });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /docs\.json/);
});
