import { beforeAll, describe, expect, it } from "vitest";
import type { ParsedSkillBlock } from "../src/core/agent-session.ts";
import { SkillInvocationMessageComponent } from "../src/modes/interactive/components/skill-invocation-message.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

beforeAll(() => initTheme("dark"));

const block: ParsedSkillBlock = {
	name: "brainstorming",
	location: "/skills/brainstorming/SKILL.md",
	content: "# Brainstorming\n\nAsk questions before proposing.",
	userMessage: "我要起一个网名",
};

describe("SkillInvocationMessageComponent", () => {
	it("collapses to a single header line without extra padding", () => {
		const component = new SkillInvocationMessageComponent(block);
		const lines = component.render(60);
		expect(lines).toHaveLength(1);
		expect(stripAnsi(lines[0] ?? "")).toContain("[skill] brainstorming");
		expect(stripAnsi(lines[0] ?? "")).toContain("to expand");
	});

	it("expands to the skill body", () => {
		const component = new SkillInvocationMessageComponent(block);
		component.setExpanded(true);
		const text = stripAnsi(component.render(60).join("\n"));
		expect(text).toContain("[skill]");
		expect(text).toContain("Ask questions before proposing.");
	});
});
