import { describe, expect, it } from "vitest";
import { BUILTIN_SLASH_COMMANDS, parseSkillsCommand } from "../src/core/slash-commands.ts";

describe("parseSkillsCommand", () => {
	it("matches the bare command", () => expect(parseSkillsCommand("/skills")).toEqual({}));
	it("extracts a query", () => expect(parseSkillsCommand("/skills review this")).toEqual({ query: "review this" }));
	it("treats trailing whitespace as no query", () => expect(parseSkillsCommand("/skills   ")).toEqual({}));
	it("accepts tabs and newlines after the command", () => {
		expect(parseSkillsCommand("/skills\treview")).toEqual({ query: "review" });
		expect(parseSkillsCommand("/skills\nreview this")).toEqual({ query: "review this" });
	});
	it("ignores other commands", () => {
		expect(parseSkillsCommand("/settings")).toBeUndefined();
		expect(parseSkillsCommand("/skillsx")).toBeUndefined();
	});
});

describe("builtin slash commands", () => {
	it("registers /skills with an argument hint", () => {
		expect(BUILTIN_SLASH_COMMANDS).toContainEqual(
			expect.objectContaining({ name: "skills", argumentHint: "[query]" }),
		);
	});
});
