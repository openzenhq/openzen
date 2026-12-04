import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { defineFeatureSessionEntry, readFeatureSessionEntries } from "../../src/core/feature-session-entries.ts";
import { SessionManager } from "../../src/core/session-manager.ts";

function asRecord(data: unknown): Record<string, unknown> {
	if (data === null || typeof data !== "object" || Array.isArray(data)) {
		throw new Error("expected an object");
	}
	return data as Record<string, unknown>;
}

const stateEntry = defineFeatureSessionEntry({
	customType: "task.state",
	version: 2,
	schema: Type.Object({ count: Type.Number(), label: Type.String() }),
	migrations: [
		{
			from: 0,
			to: 1,
			migrate: (data) => {
				const raw = asRecord(data);
				return { ...raw, count: Number(raw.count) };
			},
		},
		{
			from: 1,
			to: 2,
			migrate: (data) => {
				const raw = asRecord(data);
				return { ...raw, count: Number(raw.count) + 1 };
			},
		},
	],
});

describe("feature session entry migration", () => {
	it("applies every migration between the stored and current versions", () => {
		const manager = SessionManager.inMemory("C:/workspace");
		manager.appendCustomEntry(stateEntry.customType, { count: "4", label: "legacy" }, { schemaVersion: 0 });
		manager.appendCustomEntry(stateEntry.customType, { count: 1, label: "v1" }, { schemaVersion: 1 });

		const result = readFeatureSessionEntries(manager, stateEntry);

		expect(result.issues).toEqual([]);
		expect(result.entries.map((entry) => entry.data)).toEqual([
			{ count: 5, label: "legacy" },
			{ count: 2, label: "v1" },
		]);
		expect(result.entries.map((entry) => entry.schemaVersion)).toEqual([2, 2]);
	});

	it("reports a missing migration path instead of guessing", () => {
		const incomplete = defineFeatureSessionEntry({
			customType: "task.incomplete",
			version: 2,
			schema: Type.Object({ count: Type.Number() }),
			migrations: [{ from: 0, to: 1, migrate: (data) => data }],
		});
		const manager = SessionManager.inMemory("C:/workspace");
		manager.appendCustomEntry(incomplete.customType, { count: 1 }, { schemaVersion: 1 });

		const result = readFeatureSessionEntries(manager, incomplete);

		expect(result.entries).toEqual([]);
		expect(result.issues).toMatchObject([{ customType: "task.incomplete", reason: "migration" }]);
	});

	it("skips an entry whose migration throws", () => {
		const throwing = defineFeatureSessionEntry({
			customType: "task.throwing",
			version: 1,
			schema: Type.Object({ value: Type.Number() }),
			migrations: [
				{
					from: 0,
					to: 1,
					migrate: () => {
						throw new Error("bad data");
					},
				},
			],
		});
		const manager = SessionManager.inMemory("C:/workspace");
		manager.appendCustomEntry(throwing.customType, { value: 1 }, { schemaVersion: 0 });
		manager.appendCustomEntry(throwing.customType, { value: 2 }, { schemaVersion: 1 });

		const result = readFeatureSessionEntries(manager, throwing);

		expect(result.entries.map((entry) => entry.data)).toEqual([{ value: 2 }]);
		expect(result.issues).toMatchObject([{ customType: "task.throwing", reason: "migration" }]);
	});

	it("reports a future version as a version issue", () => {
		const manager = SessionManager.inMemory("C:/workspace");
		manager.appendCustomEntry(stateEntry.customType, { count: 1, label: "future" }, { schemaVersion: 3 });

		const result = readFeatureSessionEntries(manager, stateEntry);

		expect(result.entries).toEqual([]);
		expect(result.issues).toMatchObject([{ customType: "task.state", reason: "version" }]);
	});
});
