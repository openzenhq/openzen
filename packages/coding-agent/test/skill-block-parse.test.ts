import { describe, expect, it } from "vitest";
import { parseSkillBlock, parseSkillBlocks } from "../src/core/agent-session.ts";

const first = '<skill name="first" location="/a/SKILL.md">\nFirst body.\n</skill>';
const second = '<skill name="second" location="/b/SKILL.md">\nSecond body.\n</skill>';

describe("parseSkillBlocks", () => {
	it("parses two consecutive skill blocks and the trailing request", () => {
		const result = parseSkillBlocks(`${first}\n\n${second}\n\ndo both`);
		expect(result.blocks).toHaveLength(2);
		expect(result.blocks[0]).toMatchObject({ name: "first", location: "/a/SKILL.md" });
		expect(result.blocks[1]).toMatchObject({ name: "second", location: "/b/SKILL.md" });
		expect(result.userMessage).toBe("do both");
	});

	it("parses two skill blocks without a request", () => {
		const result = parseSkillBlocks(`${first}\n\n${second}`);
		expect(result.blocks).toHaveLength(2);
		expect(result.userMessage).toBeUndefined();
	});

	it("returns a single block unchanged", () => {
		const result = parseSkillBlocks(`${first}\n\ndo it`);
		expect(result.blocks).toHaveLength(1);
		expect(result.blocks[0]).toMatchObject({ name: "first" });
		expect(result.userMessage).toBe("do it");
	});

	it("returns no blocks and keeps the text as the request for plain text", () => {
		expect(parseSkillBlocks("no skill here")).toEqual({ blocks: [], userMessage: "no skill here" });
	});

	it("leaves malformed text untouched when no block parses", () => {
		const result = parseSkillBlocks('<skill name="x">');
		expect(result.blocks).toEqual([]);
		expect(result.userMessage).toBe('<skill name="x">');
	});
});

describe("parseSkillBlock (single, public API)", () => {
	it("still parses a single skill block", () => {
		const result = parseSkillBlock(`${first}\n\ndo it`);
		expect(result).toMatchObject({ name: "first", userMessage: "do it" });
	});

	it("still returns null for text without a skill block", () => {
		expect(parseSkillBlock("plain")).toBeNull();
	});
});
