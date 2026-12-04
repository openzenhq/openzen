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

describe("invalid feature session entries", () => {
	it("reports a schema issue and keeps reading valid entries", () => {
		const manager = SessionManager.inMemory("C:/workspace");
		manager.appendCustomEntry(noteEntry.customType, { text: 42 }, { schemaVersion: 1 });
		manager.appendCustomEntry(noteEntry.customType, { text: "valid" }, { schemaVersion: 1 });

		const result = readFeatureSessionEntries(manager, noteEntry);

		expect(result.entries.map((entry) => entry.data)).toEqual([{ text: "valid" }]);
		expect(result.issues).toMatchObject([{ customType: "task.note", reason: "schema" }]);
		expect(result.issues[0]?.entryId.length).toBeGreaterThan(0);
	});

	it("validates migrated data", () => {
		const migrated = defineFeatureSessionEntry({
			customType: "task.migrated",
			version: 2,
			schema: Type.Object({ text: Type.String() }),
			migrations: [
				{ from: 0, to: 1, migrate: () => ({ text: "one" }) },
				{ from: 1, to: 2, migrate: () => ({ text: 7 }) },
			],
		});
		const manager = SessionManager.inMemory("C:/workspace");
		manager.appendCustomEntry(migrated.customType, {}, { schemaVersion: 0 });

		const result = readFeatureSessionEntries(manager, migrated);

		expect(result.entries).toEqual([]);
		expect(result.issues).toMatchObject([{ customType: "task.migrated", reason: "schema" }]);
	});

	it("never throws for damaged stored data", () => {
		const manager = SessionManager.inMemory("C:/workspace");
		manager.appendCustomEntry(noteEntry.customType, null, { schemaVersion: 1 });
		manager.appendCustomEntry(noteEntry.customType, undefined, {
			schemaVersion: "1" as unknown as number,
		});

		const result = readFeatureSessionEntries(manager, noteEntry);

		expect(result.entries).toEqual([]);
		expect(result.issues.every((issue) => issue.reason === "schema" || issue.reason === "version")).toBe(true);
	});
});
