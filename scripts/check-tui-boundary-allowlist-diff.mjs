import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ALLOWLIST_PATH = ["scripts", "foundation", "tui-boundary-allowlist.json"];

function parseEntries(text) {
	if (text.trim().length === 0) return [];
	const parsed = JSON.parse(text);
	if (parsed === null || typeof parsed !== "object" || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
		throw new Error("unsupported tui boundary allowlist");
	}
	return parsed.entries.map((entry) => {
		if (
			entry === null ||
			typeof entry !== "object" ||
			typeof entry.file !== "string" ||
			typeof entry.specifier !== "string"
		) {
			throw new Error("invalid tui boundary allowlist entry");
		}
		return entry;
	});
}

function entryKey({ file, specifier }) {
	return `${file}\u0000${specifier}`;
}

/** Entries present in `currentText` but not in `baseText`; allowlist growth is a failure. */
export function findAddedAllowlistEntries(baseText, currentText) {
	const baseKeys = new Set(parseEntries(baseText).map(entryKey));
	return parseEntries(currentText).filter((entry) => !baseKeys.has(entryKey(entry)));
}

function readBaseAllowlist(base) {
	const path = ALLOWLIST_PATH.join("/");
	try {
		return execFileSync("git", ["show", `${base}:${path}`], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		});
	} catch {
		return "";
	}
}

function runCli(args) {
	const values = parseArgs({
		args,
		options: { base: { type: "string" } },
		allowPositionals: false,
		strict: true,
	}).values;
	const base = values.base ?? "origin/main";
	const currentPath = resolve(process.cwd(), ...ALLOWLIST_PATH);
	const currentText = existsSync(currentPath) ? readFileSync(currentPath, "utf8") : "";
	let added;
	try {
		added = findAddedAllowlistEntries(readBaseAllowlist(base), currentText);
	} catch (error) {
		console.error(error.message);
		return 1;
	}
	if (added.length === 0) {
		console.log(`TUI boundary allowlist did not grow relative to ${base}.`);
		return 0;
	}
	for (const entry of added) console.error(`${entry.file}: ${entry.specifier} is a new allowlist entry`);
	console.error("TUI boundary allowlist may only shrink; remove the new entries.");
	return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = runCli(process.argv.slice(2));
}
