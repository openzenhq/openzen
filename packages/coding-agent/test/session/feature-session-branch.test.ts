import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { defineFeatureSessionEntry, readFeatureSessionEntries } from "../../src/core/feature-session-entries.ts";
import { SessionManager } from "../../src/core/session-manager.ts";

const noteEntry = defineFeatureSessionEntry({
	customType: "task.note",
	version: 1,
	schema: Type.Object({ text: Type.String() }),
	migrations: [],
});

const tempDirs: string[] = [];

afterEach(() => {
	for (const directory of tempDirs.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

describe("feature session entry branches", () => {
	it("reads only the active branch, not sibling branches", () => {
		const manager = SessionManager.inMemory("C:/workspace");
		const rootId = manager.appendCustomEntry(noteEntry.customType, { text: "root" }, { schemaVersion: 1 });
		const leafA = manager.appendCustomEntry(noteEntry.customType, { text: "a" }, { schemaVersion: 1 });

		manager.branch(rootId);
		manager.appendCustomEntry(noteEntry.customType, { text: "b" }, { schemaVersion: 1 });

		expect(readFeatureSessionEntries(manager, noteEntry).entries.map((entry) => entry.data.text)).toEqual([
			"root",
			"b",
		]);
		expect(
			readFeatureSessionEntries(manager, noteEntry, { leafId: leafA }).entries.map((entry) => entry.data.text),
		).toEqual(["root", "a"]);
		expect(manager.getEntries().filter((entry) => entry.type === "custom")).toHaveLength(3);
	});

	it("returns copied entries after forking the active branch", () => {
		const directory = mkdtempSync(join(tmpdir(), "openzen-feature-branch-"));
		tempDirs.push(directory);
		const manager = SessionManager.create(join(directory, "workspace"), join(directory, "sessions"));
		manager.appendMessage({ role: "user", content: "fork me", timestamp: Date.now() });
		manager.appendCustomEntry(noteEntry.customType, { text: "first" }, { schemaVersion: 1 });
		manager.appendCustomEntry(noteEntry.customType, { text: "second" }, { schemaVersion: 1 });
		const leafId = manager.getLeafId();
		if (!leafId) throw new Error("expected a leaf");

		const forkedPath = manager.createBranchedSession(leafId);
		if (!forkedPath) throw new Error("expected a forked session path");

		expect(readFeatureSessionEntries(manager, noteEntry).entries.map((entry) => entry.data.text)).toEqual([
			"first",
			"second",
		]);

		const reopened = SessionManager.open(forkedPath, join(directory, "sessions"), join(directory, "workspace"));
		try {
			expect(readFeatureSessionEntries(reopened, noteEntry).entries.map((entry) => entry.data.text)).toEqual([
				"first",
				"second",
			]);
		} finally {
			reopened.dispose();
		}
	});
});
