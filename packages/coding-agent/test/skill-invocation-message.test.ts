import { beforeAll, describe, expect, it } from "vitest";
import type { ParsedSkillBlock } from "../src/core/agent-session.ts";
import { SkillInvocationMessageComponent } from "../src/modes/interactive/components/skill-invocation-message.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

beforeAll(() => initTheme("dark"));

const single: ParsedSkillBlock = {
	name: "brainstorming",
	location: "/skills/brainstorming/SKILL.md",
	content: "# Brainstorming\n\nAsk questions before proposing.",
	userMessage: undefined,
};

const second: ParsedSkillBlock = {
	name: "code-review",
	location: "/skills/code-review/SKILL.md",
	content: "# Review\n\nCheck the diff.",
	userMessage: undefined,
};

describe("SkillInvocationMessageComponent", () => {
	it("collapses one skill to a single header line without extra padding", () => {
		const component = new SkillInvocationMessageComponent([single]);
		const lines = component.render(60);
		expect(lines).toHaveLength(1);
		expect(stripAnsi(lines[0] ?? "")).toContain("[skill] brainstorming");
		expect(stripAnsi(lines[0] ?? "")).toContain("to expand");
	});

	it("collapses several skills into one line listing every name", () => {
		const component = new SkillInvocationMessageComponent([single, second]);
		const lines = component.render(60);
		expect(lines).toHaveLength(1);
		const line = stripAnsi(lines[0] ?? "");
		expect(line).toContain("brainstorming");
		expect(line).toContain("code-review");
	});

	it("expands every skill body", () => {
		const component = new SkillInvocationMessageComponent([single, second]);
		component.setExpanded(true);
		const text = stripAnsi(component.render(60).join("\n"));
		expect(text).toContain("Ask questions before proposing.");
		expect(text).toContain("Check the diff.");
	});
});
