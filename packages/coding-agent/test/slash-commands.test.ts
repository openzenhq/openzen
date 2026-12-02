import { describe, expect, it } from "vitest";
import {
	BUILTIN_SLASH_COMMANDS,
	buildSkillCommandText,
	parseSkillsCommand,
	splitLeadingSkillCommands,
} from "../src/core/slash-commands.ts";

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

	it("registers /approval", () => {
		expect(BUILTIN_SLASH_COMMANDS).toContainEqual(
			expect.objectContaining({
				name: "approval",
				description: "Set the tool approval mode for this session",
			}),
		);
	});
});

describe("splitLeadingSkillCommands", () => {
	it("returns no commands for plain text", () => {
		expect(splitLeadingSkillCommands("do this")).toEqual({ names: [], rest: "do this" });
	});

	it("parses consecutive commands and keeps the request", () => {
		expect(splitLeadingSkillCommands("/skill:a /skill:b do it")).toEqual({
			names: ["a", "b"],
			rest: "do it",
		});
	});

	it("accepts tabs, newlines, and leading whitespace", () => {
		expect(splitLeadingSkillCommands("  /skill:a\n/skill:b\tdo it")).toEqual({
			names: ["a", "b"],
			rest: "do it",
		});
	});

	it("stops at the first token that is not a skill command", () => {
		expect(splitLeadingSkillCommands("/skill:a hello /skill:b")).toEqual({
			names: ["a"],
			rest: "hello /skill:b",
		});
	});

	it("keeps a malformed leading prefix in the request", () => {
		expect(splitLeadingSkillCommands("/skill: /skill:a")).toEqual({
			names: [],
			rest: "/skill: /skill:a",
		});
		expect(splitLeadingSkillCommands("/skill:a/skill:b")).toEqual({
			names: [],
			rest: "/skill:a/skill:b",
		});
	});

	it("handles a command with no request", () => {
		expect(splitLeadingSkillCommands("/skill:a")).toEqual({ names: ["a"], rest: "" });
		expect(splitLeadingSkillCommands("/skill:a   ")).toEqual({ names: ["a"], rest: "" });
	});
});

describe("buildSkillCommandText", () => {
	const known = new Set(["a", "b"]);

	it("appends a trailing space for a new selection", () => {
		expect(buildSkillCommandText(["a"], { names: [], rest: "" }, known)).toBe("/skill:a ");
	});

	it("merges checked existing skills with new ones", () => {
		expect(buildSkillCommandText(["a", "b"], { names: ["a"], rest: "do it" }, known)).toBe("/skill:a /skill:b do it");
	});

	it("drops an existing skill that is no longer selected", () => {
		expect(buildSkillCommandText(["a"], { names: ["a", "b"], rest: "do it" }, known)).toBe("/skill:a do it");
	});

	it("preserves unknown leading commands and the user request", () => {
		expect(buildSkillCommandText(["b"], { names: ["a", "old"], rest: "do it" }, known)).toBe(
			"/skill:b /skill:old do it",
		);
	});

	it("returns just the request when nothing is selected", () => {
		expect(buildSkillCommandText([], { names: ["a"], rest: "do it" }, known)).toBe("do it");
		expect(buildSkillCommandText([], { names: [], rest: "do it" }, known)).toBe("do it");
	});

	it("deduplicates names", () => {
		expect(buildSkillCommandText(["a", "a"], { names: ["a"], rest: "" }, known)).toBe("/skill:a ");
	});
});
