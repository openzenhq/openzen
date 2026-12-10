import assert from "node:assert/strict";
import test from "node:test";
import { findAddedAllowlistEntries } from "./check-tui-boundary-allowlist-diff.mjs";

const entry = (file, specifier) => ({ file, specifier });

test("allows unchanged entries and removals", () => {
	const base = JSON.stringify({
		version: 1,
		entries: [entry("a.ts", "one"), entry("b.ts", "two")],
	});
	const current = JSON.stringify({ version: 1, entries: [entry("a.ts", "one")] });
	assert.deepEqual(findAddedAllowlistEntries(base, current), []);
});

test("reports a manually added entry", () => {
	const base = JSON.stringify({ version: 1, entries: [entry("a.ts", "one")] });
	const current = JSON.stringify({
		version: 1,
		entries: [entry("a.ts", "one"), entry("b.ts", "two")],
	});
	assert.deepEqual(findAddedAllowlistEntries(base, current), [entry("b.ts", "two")]);
});

test("treats a missing base file as an empty allowlist", () => {
	const current = JSON.stringify({ version: 1, entries: [entry("a.ts", "one")] });
	assert.deepEqual(findAddedAllowlistEntries("", current), [entry("a.ts", "one")]);
});
