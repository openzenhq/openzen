import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { defineFeatureSessionEntry, readFeatureSessionEntries } from "../../src/core/feature-session-entries.ts";
import { SessionManager } from "../../src/core/session-manager.ts";

const noteEntry = defineFeatureSessionEntry({
	customType: "task.note",
	version: 1,
	schema: Type.Object({ text: Type.String() }),
	migrations: [],
});

describe("feature session entries", () => {
	it("appends the definition version and reads active-branch entries oldest first", () => {
		const manager = SessionManager.inMemory("C:/workspace");
		manager.appendCustomEntry(noteEntry.customType, { text: "one" }, { schemaVersion: noteEntry.version });
		manager.appendCustomEntry(noteEntry.customType, { text: "two" }, { schemaVersion: noteEntry.version });

		const result = readFeatureSessionEntries(manager, noteEntry);

		expect(result.issues).toEqual([]);
		expect(result.entries.map((entry) => entry.data.text)).toEqual(["one", "two"]);
		expect(result.entries.map((entry) => entry.schemaVersion)).toEqual([1, 1]);
		expect(result.entries[0]?.customType).toBe("task.note");
		const stored = manager.getEntries().find((entry) => entry.type === "custom");
		expect(stored).toMatchObject({ type: "custom", customType: "task.note", schemaVersion: 1 });
	});

	it("accepts absent-version data as legacy version 1 when the schema matches", () => {
		const manager = SessionManager.inMemory("C:/workspace");
		manager.appendCustomEntry(noteEntry.customType, { text: "legacy" });

		const result = readFeatureSessionEntries(manager, noteEntry);

		expect(result.issues).toEqual([]);
		expect(result.entries[0]?.schemaVersion).toBe(1);
		expect(result.entries[0]?.data).toEqual({ text: "legacy" });
	});

	it("skips a future version and reports a version issue", () => {
		const manager = SessionManager.inMemory("C:/workspace");
		manager.appendCustomEntry(noteEntry.customType, { text: "future" }, { schemaVersion: 2 });

		const result = readFeatureSessionEntries(manager, noteEntry);

		expect(result.entries).toEqual([]);
		expect(result.issues).toMatchObject([{ customType: "task.note", reason: "version" }]);
	});

	it("ignores other custom types and custom messages", () => {
		const manager = SessionManager.inMemory("C:/workspace");
		manager.appendCustomEntry("other.note", { text: "other" }, { schemaVersion: 1 });
		manager.appendCustomMessageEntry("task.note", "message", false);
		manager.appendCustomEntry(noteEntry.customType, { text: "mine" }, { schemaVersion: 1 });

		const result = readFeatureSessionEntries(manager, noteEntry);

		expect(result.issues).toEqual([]);
		expect(result.entries.map((entry) => entry.data.text)).toEqual(["mine"]);
	});

	it("rejects definitions with a non-positive version or a bad migration chain", () => {
		const schema = Type.Object({ text: Type.String() });
		expect(() => defineFeatureSessionEntry({ customType: "task.bad", version: 0, schema, migrations: [] })).toThrow(
			/version/,
		);
		expect(() =>
			defineFeatureSessionEntry({
				customType: "task.bad",
				version: 2,
				schema,
				migrations: [{ from: 1, to: 2, migrate: (data) => data }],
			}),
		).toThrow(/migration/);
		expect(() =>
			defineFeatureSessionEntry({
				customType: "task.bad",
				version: 3,
				schema,
				migrations: [
					{ from: 0, to: 1, migrate: (data) => data },
					{ from: 2, to: 3, migrate: (data) => data },
				],
			}),
		).toThrow(/migration/);
	});
});
