import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { compareBaseline, loadBaseline, updateBaseline, writeBaseline } from "./lib/baseline.mjs";
import { PUBLIC_CONTRACT_PAGES } from "./lib/public-pages.mjs";

const DOCS_PARTS = ["packages", "coding-agent", "docs"];
const MANIFEST_NAME = "docs.json";
const LINK_PATTERN = /!?\[[^\]]*\]\(([^)\s]+)\)/g;
const STANDALONE_PI = /\bPi\b/;
const STRUCTURAL_KINDS = new Set([
	"unlisted",
	"missing-target",
	"duplicate-path",
	"broken-link",
	"redirect-target",
	"public-page-missing",
]);

function problem(file, kind, detail) {
	return { file, kind, detail };
}

function collectNavigation(items, paths, titles) {
	for (const item of items) {
		if (typeof item.path === "string") {
			paths.push(item.path);
			if (!titles.has(item.path) && typeof item.title === "string") titles.set(item.path, item.title);
		}
		if (Array.isArray(item.items)) collectNavigation(item.items, paths, titles);
	}
}

function collectMarkdownFiles(directory, prefix = "", files = []) {
	const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) => {
		if (left.name < right.name) return -1;
		if (left.name > right.name) return 1;
		return 0;
	});
	for (const entry of entries) {
		const path = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			collectMarkdownFiles(join(directory, entry.name), path, files);
		} else if (entry.isFile() && entry.name.endsWith(".md")) {
			files.push(path);
		}
	}
	return files;
}

function isExternalTarget(target) {
	return (
		target.startsWith("http:") ||
		target.startsWith("https:") ||
		target.startsWith("mailto:") ||
		target.startsWith("#") ||
		target.startsWith("/")
	);
}

/** Check docs.json navigation coverage and relative Markdown links. */
export function checkDocs({ root }) {
	const docsDirectory = join(root, ...DOCS_PARTS);
	const manifestPath = join(docsDirectory, MANIFEST_NAME);
	const manifestFile = [...DOCS_PARTS, MANIFEST_NAME].join("/");
	let manifest;
	try {
		manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
	} catch (error) {
		throw new Error(`invalid ${MANIFEST_NAME} (${manifestPath}): ${error.message}`);
	}
	if (!Array.isArray(manifest.navigation)) {
		throw new Error(`invalid ${MANIFEST_NAME}: navigation must be an array (${manifestPath})`);
	}
	if (manifest.redirects !== undefined && !Array.isArray(manifest.redirects)) {
		throw new Error(`invalid ${MANIFEST_NAME}: redirects must be an array (${manifestPath})`);
	}

	const navigationPaths = [];
	const navigationTitles = new Map();
	collectNavigation(manifest.navigation, navigationPaths, navigationTitles);
	const problems = [];
	const listed = new Set();
	for (const path of navigationPaths) {
		if (listed.has(path)) problems.push(problem(manifestFile, "duplicate-path", path));
		else listed.add(path);
	}

	const markdownFiles = collectMarkdownFiles(docsDirectory);
	const contents = new Map();
	for (const page of markdownFiles) contents.set(page, readFileSync(join(docsDirectory, page), "utf8"));
	for (const page of markdownFiles) {
		if (!listed.has(page)) problems.push(problem([...DOCS_PARTS, page].join("/"), "unlisted", page));
	}
	for (const path of listed) {
		if (!existsSync(join(docsDirectory, path))) {
			problems.push(problem(manifestFile, "missing-target", path));
		}
	}
	for (const page of markdownFiles) {
		for (const match of contents.get(page).matchAll(LINK_PATTERN)) {
			const target = match[1];
			if (isExternalTarget(target)) continue;
			const fileTarget = target.split("#")[0];
			if (!fileTarget) continue;
			if (!existsSync(resolve(docsDirectory, fileTarget))) {
				problems.push(problem([...DOCS_PARTS, page].join("/"), "broken-link", target));
			}
		}
	}
	for (const redirect of manifest.redirects ?? []) {
		if (typeof redirect?.to === "string" && !existsSync(join(docsDirectory, redirect.to))) {
			problems.push(problem(manifestFile, "redirect-target", redirect.to));
		}
	}
	for (const page of PUBLIC_CONTRACT_PAGES) {
		const content = contents.get(page);
		if (content === undefined) {
			problems.push(problem([...DOCS_PARTS, page].join("/"), "public-page-missing", page));
			continue;
		}
		const file = [...DOCS_PARTS, page].join("/");
		const title = navigationTitles.get(page);
		if (title && STANDALONE_PI.test(title)) problems.push(problem(file, "pi-title", title));
		const heading = content.match(/^#\s+(.+)$/m)?.[1]?.trim();
		if (heading && STANDALONE_PI.test(heading)) problems.push(problem(file, "pi-title", heading));
		for (const line of content.split(/\r?\n/)) {
			if (/"\$schema"\s*:\s*"[^"]*pi\.dev/.test(line)) problems.push(problem(file, "schema-pi-dev", "pi.dev"));
		}
	}
	return problems;
}

function brandKey(item) {
	return `${item.file}|${item.kind}|${item.detail}`;
}

function printProblems(items) {
	for (const item of items) console.error(`${item.file}: ${item.kind}: ${item.detail}`);
}

function printStale(entries) {
	for (const entry of entries) {
		console.error(`stale docs baseline entry ${entry.key}: baseline count ${entry.count}, current count is lower`);
	}
}

function printBlocked(entries) {
	for (const entry of entries) {
		console.error(
			`new docs brand debt ${entry.key}: count ${entry.count}, baseline ${entry.baselineCount}; rerun with --accept-new --reason <text>`,
		);
	}
}

function runCli(args) {
	let values;
	try {
		values = parseArgs({
			args,
			options: {
				root: { type: "string" },
				update: { type: "boolean" },
				"accept-new": { type: "boolean" },
				reason: { type: "string" },
				json: { type: "boolean" },
			},
			allowPositionals: false,
			strict: true,
		}).values;
	} catch (error) {
		console.error(error.message);
		return 2;
	}

	const root = resolve(values.root ?? process.cwd());
	const update = values.update === true;
	const acceptNew = values["accept-new"] === true;
	if (update && acceptNew) {
		console.error("--update and --accept-new are mutually exclusive");
		return 2;
	}
	if (values.reason !== undefined && !acceptNew) {
		console.error("--reason requires --accept-new");
		return 2;
	}
	if (acceptNew && (values.reason ?? "").trim().length === 0) {
		console.error("--accept-new requires a non-empty --reason");
		return 2;
	}

	let problems;
	try {
		problems = checkDocs({ root });
	} catch (error) {
		console.error(error.message);
		return 1;
	}
	const structural = problems.filter((item) => STRUCTURAL_KINDS.has(item.kind));
	const brand = problems.filter((item) => !STRUCTURAL_KINDS.has(item.kind));
	const baselinePath = join(root, "scripts", "foundation", "docs-baseline.json");
	const baseline = loadBaseline(baselinePath);
	const compared = compareBaseline(brand, baseline.entries, { keyOf: brandKey });

	if (!update && !acceptNew) {
		if (values.json) {
			console.log(JSON.stringify({ structural, fresh: compared.fresh, stale: compared.stale, blocked: [] }, null, 2));
		} else {
			printProblems(structural);
			printProblems(compared.fresh);
			printStale(compared.stale);
		}
		return structural.length > 0 || compared.fresh.length > 0 || compared.stale.length > 0 ? 1 : 0;
	}

	if (structural.length > 0) {
		if (values.json) {
			console.log(JSON.stringify({ structural, fresh: compared.fresh, stale: compared.stale, blocked: [] }, null, 2));
		} else {
			printProblems(structural);
		}
		return 1;
	}

	const { baseline: nextBaseline, blocked } = updateBaseline(brand, baseline.entries, {
		keyOf: brandKey,
		acceptNew,
		reason: values.reason ?? "",
	});
	if (values.json) {
		console.log(JSON.stringify({ structural, fresh: compared.fresh, stale: compared.stale, blocked }, null, 2));
	} else if (blocked.length > 0) {
		printBlocked(blocked);
	}
	if (blocked.length > 0) return 1;
	writeBaseline(baselinePath, nextBaseline);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = runCli(process.argv.slice(2));
}
