import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExtensionFactory, InlineExtension } from "../../src/core/extensions/types.ts";
import { FEATURE_IDS } from "../../src/extensions/feature-ids.ts";
import {
	assertFeatureRegistry,
	builtInExtensions,
	composeBuiltInExtensions,
	type FeatureModule,
	featureModules,
} from "../../src/extensions/index.ts";
import { createTestExtensionsResult } from "../utilities.ts";

const infrastructureNames = ["llama.cpp", "codemode", "tool-search"];
const factory: ExtensionFactory = () => {};

function namedEntries(entries: readonly InlineExtension[]) {
	return entries.map((entry) => {
		if (typeof entry === "function") throw new Error("builtInExtensions must contain named entries");
		return entry;
	});
}

function extensionByName(entries: readonly InlineExtension[], name: string) {
	const extension = namedEntries(entries).find((entry) => entry.name === name);
	if (!extension) throw new Error(`extension ${name} not found`);
	return extension;
}

describe("feature registry", () => {
	it("keeps the existing infrastructure entries and mcp ordering", () => {
		const entries = namedEntries(builtInExtensions);
		expect(entries.map((entry) => entry.name)).toEqual([
			...infrastructureNames,
			...featureModules.map((feature) => feature.id),
			"mcp",
		]);
		expect(entries.at(-1)?.name).toBe("mcp");

		for (const name of infrastructureNames) {
			expect(extensionByName(builtInExtensions, name).builtin).toBe(true);
		}
		expect(extensionByName(builtInExtensions, "llama.cpp").replaceable).toBeUndefined();
		expect(extensionByName(builtInExtensions, "codemode").replaceable).toBe(true);
		expect(extensionByName(builtInExtensions, "tool-search").replaceable).toBe(true);
		expect(extensionByName(builtInExtensions, "mcp").replaceable).toBe(true);
		for (const name of [...infrastructureNames, "mcp"]) {
			expect(extensionByName(builtInExtensions, name).hidden).toBe(true);
		}
	});

	it("maps every production feature module onto a builtin:<id> registration", () => {
		for (const feature of featureModules) {
			const entry = extensionByName(builtInExtensions, feature.id);
			expect(entry.builtin).toBe(true);
			expect(entry.factory).toBe(feature.factory);
			expect(entry.replaceable).toBe(feature.replaceable === true ? true : undefined);
			expect(entry.hidden).toBe(feature.hidden === true ? true : undefined);
		}
	});

	it("composes fixture modules with the planned order and flags", () => {
		const fixture: readonly FeatureModule[] = [
			{ id: "task", factory, replaceable: true },
			{ id: "quiet", factory, hidden: true },
		];
		const entries = namedEntries(composeBuiltInExtensions(fixture));
		expect(entries.map((entry) => entry.name)).toEqual([...infrastructureNames, "task", "quiet", "mcp"]);
		expect(entries.at(-1)?.name).toBe("mcp");

		expect(extensionByName(entries, "task")).toMatchObject({
			name: "task",
			factory,
			builtin: true,
			replaceable: true,
		});
		expect(extensionByName(entries, "task").hidden).toBeUndefined();
		expect(extensionByName(entries, "quiet").hidden).toBe(true);
		expect(extensionByName(entries, "quiet").replaceable).toBeUndefined();
	});

	it("keeps FEATURE_IDS and featureModules in exact agreement", () => {
		expect([...FEATURE_IDS].sort()).toEqual(featureModules.map((feature) => feature.id).sort());
		expect(new Set(featureModules.map((feature) => feature.id)).size).toBe(featureModules.length);
	});

	it("ships no feature ids outside the registered modules", () => {
		for (const id of FEATURE_IDS) {
			expect(featureModules.some((feature) => feature.id === id)).toBe(true);
		}
	});

	it("guards fixture registries against missing, extra, and duplicate ids", () => {
		expect(() => assertFeatureRegistry(new Set(["task"]), [{ id: "task", factory }])).not.toThrow();
		expect(() => assertFeatureRegistry(new Set(), [{ id: "task", factory }])).toThrow(/absent/);
		expect(() => assertFeatureRegistry(new Set(["task", "ghost"]), [{ id: "task", factory }])).toThrow(/disagree/);
		expect(() =>
			assertFeatureRegistry(new Set(["task", "other"]), [
				{ id: "task", factory },
				{ id: "task", factory },
			]),
		).toThrow(/duplicate/);
	});

	it("loads a feature fixture through its builtin:<id> path", async () => {
		const directory = mkdtempSync(join(tmpdir(), "openzen-feature-load-"));
		try {
			const result = await createTestExtensionsResult([{ path: "builtin:task", factory }], directory);
			expect(result.errors).toEqual([]);
			expect(result.extensions[0]).toMatchObject({
				path: "builtin:task",
				sourceInfo: { path: "builtin:task", source: "builtin" },
			});
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	});
});
