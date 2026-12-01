import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { compareBaseline, loadBaseline, updateBaseline, writeBaseline } from "./lib/baseline.mjs";

const a = { file: "a.ts", kind: "env-read", token: "PI_X" };
const b = { file: "b.ts", kind: "env-read", token: "PI_Y" };
const keyOf = (value) => `${value.file}|${value.kind}|${value.token}`;
const baseline = [{ key: keyOf(a), count: 2 }];

test("compares current items against baseline counts", () => {
	assert.deepEqual(compareBaseline([a, a], baseline, { keyOf }), { fresh: [], stale: [] });
	assert.equal(compareBaseline([a], baseline, { keyOf }).stale[0].count, 2);
	const increased = compareBaseline([a, a, a], baseline, { keyOf });
	assert.equal(increased.fresh.length, 1);
	assert.equal(keyOf(increased.fresh[0]), keyOf(a));
});

test("shrinks stale counts and removes absent entries", () => {
	let result = updateBaseline([a], baseline, { keyOf });
	assert.deepEqual(result.blocked, []);
	assert.equal(result.baseline.entries[0].count, 1);

	result = updateBaseline([b], [{ key: keyOf(a), count: 1 }, { key: keyOf(b), count: 1 }], { keyOf });
	assert.deepEqual(result.baseline.entries.map((entry) => entry.key), [keyOf(b)]);
});

test("requires an explicit accepted reason for new keys and count increases", () => {
	let result = updateBaseline([a, a, b], baseline, { keyOf });
	assert.equal(result.blocked[0].key, keyOf(b));

	result = updateBaseline([a, a, b], baseline, { keyOf, acceptNew: true, reason: "  " });
	assert.equal(result.blocked[0].key, keyOf(b));

	result = updateBaseline([a, a, b], baseline, { keyOf, acceptNew: true, reason: "W0 debt" });
	assert.deepEqual(result.blocked, []);
	assert.equal(result.baseline.entries.find((entry) => entry.key === keyOf(b)).reason, "W0 debt");

	result = updateBaseline([a, a, a], baseline, { keyOf, acceptNew: true, reason: "count grew" });
	assert.deepEqual(result.blocked, []);
	assert.equal(result.baseline.entries.find((entry) => entry.key === keyOf(a)).count, 3);
	assert.equal(result.baseline.entries.find((entry) => entry.key === keyOf(a)).reason, "count grew");
});

test("sorts entries deterministically", () => {
	const result = updateBaseline([b, a], [], { keyOf, acceptNew: true, reason: "initial" });
	assert.deepEqual(result.baseline.entries.map((entry) => entry.key), [keyOf(a), keyOf(b)].sort());
});

test("loads a missing baseline as empty and round-trips a written baseline", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-baseline-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const path = join(root, "nested", "baseline.json");
	assert.deepEqual(loadBaseline(path), { version: 1, entries: [] });

	const value = { version: 1, entries: [{ key: "b", count: 2, reason: "r" }, { key: "a", count: 1 }] };
	writeBaseline(path, value);
	assert.deepEqual(loadBaseline(path), value);
	assert.equal(
		await readFile(path, "utf8"),
		'{\n  "version": 1,\n  "entries": [\n    {\n      "key": "b",\n      "count": 2,\n      "reason": "r"\n    },\n    {\n      "key": "a",\n      "count": 1\n    }\n  ]\n}\n',
	);
});

test("rejects zero-count baseline entries instead of keeping dead keys", () => {
	assert.throws(() => compareBaseline([], [{ key: "a", count: 0 }], { keyOf }), /positive integer/);
});

test("rejects duplicate baseline keys instead of silently overwriting them", () => {
	assert.throws(
		() => compareBaseline([], [{ key: "a", count: 1 }, { key: "a", count: 2 }], { keyOf }),
		/duplicate baseline key: a/,
	);
});
