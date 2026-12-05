import { describe, expect, it } from "vitest";
import { formatLoadedResourceSummary } from "../src/modes/interactive/components/loaded-resources.ts";

describe("formatLoadedResourceSummary", () => {
	it("counts each loaded resource kind with correct plurals", () => {
		expect(formatLoadedResourceSummary({ context: 1, skills: 47, prompts: 3, extensions: 2 })).toBe(
			"Loaded 1 context file · 47 skills · 3 prompts · 2 extensions",
		);
	});

	it("omits kinds that loaded nothing", () => {
		expect(formatLoadedResourceSummary({ context: 0, skills: 1, prompts: 0, extensions: 0 })).toBe("Loaded 1 skill");
	});

	it("returns nothing when no resources loaded", () => {
		expect(formatLoadedResourceSummary({ context: 0, skills: 0, prompts: 0, extensions: 0 })).toBeUndefined();
	});
});
