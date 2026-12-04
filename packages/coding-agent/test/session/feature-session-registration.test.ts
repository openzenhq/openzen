import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	assertFeatureSessionEntryDefinition,
	defineFeatureSessionEntry,
	readFeatureSessionEntries,
	setFeatureSessionEntryDefinitionsForTests,
} from "../../src/core/feature-session-entries.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { createHarness } from "../suite/harness.ts";

const noteEntry = defineFeatureSessionEntry({
	customType: "task.note",
	version: 1,
	schema: Type.Object({ text: Type.String() }),
	migrations: [],
});

const unregisteredEntry = defineFeatureSessionEntry({
	customType: "task.other",
	version: 1,
	schema: Type.Object({ text: Type.String() }),
	migrations: [],
});

const differentSchemaEntry = defineFeatureSessionEntry({
	customType: "task.note",
	version: 1,
	schema: Type.Object({ text: Type.Number() }),
	migrations: [],
});

const differentVersionEntry = defineFeatureSessionEntry({
	customType: "task.note",
	version: 2,
	schema: noteEntry.schema,
	migrations: [],
});

let restoreDefinitions: () => void;

beforeEach(() => {
	restoreDefinitions = setFeatureSessionEntryDefinitionsForTests({ "task.note": noteEntry });
});

afterEach(() => {
	restoreDefinitions();
});

describe("feature session entry registration", () => {
	it("rejects an unregistered definition", () => {
		expect(() => assertFeatureSessionEntryDefinition(unregisteredEntry)).toThrow(
			'Feature session entry "task.other" is not registered',
		);
	});

	it("rejects the registered customType with a different schema object", () => {
		expect(() => assertFeatureSessionEntryDefinition(differentSchemaEntry)).toThrow(
			'Feature session entry "task.note" does not match the registered schema',
		);
	});

	it("rejects the registered customType with a different version", () => {
		expect(() => assertFeatureSessionEntryDefinition(differentVersionEntry)).toThrow(
			'Feature session entry "task.note" does not match the registered version',
		);
	});

	it("accepts the registered definition and enforces it through the facade", async () => {
		expect(() => assertFeatureSessionEntryDefinition(noteEntry)).not.toThrow();
		const harness = await createHarness();
		try {
			const session = harness.session.extensionSession;
			expect(() => session.append(unregisteredEntry, { text: "nope" })).toThrow(/not registered/);
			expect(() => session.entries(unregisteredEntry)).toThrow(/not registered/);

			session.append(noteEntry, { text: "hello" });
			expect(session.entries(noteEntry).entries.map((entry) => entry.data.text)).toEqual(["hello"]);
		} finally {
			harness.cleanup();
		}
	});

	it("does not enforce registration when reading stored data through the pure helper", () => {
		const manager = SessionManager.inMemory("C:/workspace");
		manager.appendCustomEntry("task.other", { text: "stored" }, { schemaVersion: 1 });

		const result = readFeatureSessionEntries(manager, unregisteredEntry);

		expect(result.issues).toEqual([]);
		expect(result.entries.map((entry) => entry.data.text)).toEqual(["stored"]);
	});
});
