import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

describe("export HTML skill block rendering", () => {
	const templateJs = readFileSync(new URL("../src/core/export-html/template.js", import.meta.url), "utf-8");

	it("parses every consecutive skill block", () => {
		// Skill commands store a structural wrapper in the raw user message:
		//   <skill name="..." location="...">\n...\n</skill>\n\n<prompt>
		// `/skill:a /skill:b do it` expands to two wrappers, so the export renderer must consume
		// all of them; parsing only the first leaves the second block's XML visible as user text.
		expect(templateJs).toMatch(/function parseSkillBlocks\(text\)/);
		expect(templateJs).toMatch(/while \(remaining\.startsWith\('<skill name="'\)\)/);
	});

	it("renders every skill name and the user prompt", () => {
		// One skill-invocation block listing all names, then the user's own text.
		expect(templateJs).toMatch(/skillMessage\.blocks\.map\(block => block\.name\)\.join\(', '\)/);
		expect(templateJs).toMatch(/skill-invocation-label">\[skill\] \$\{escapeHtml\(names\)\}/);
		expect(templateJs).toMatch(/for \(const skillBlock of skillMessage\.blocks\)/);
	});

	it("renders skill content as markdown, not raw text", () => {
		// The skill block body is markdown (from the SKILL.md file).
		expect(templateJs).toMatch(/safeMarkedParse\(skillBlock\.content\)/);
	});

	it("keeps the sidebar tree entry for skill messages", () => {
		expect(templateJs).toMatch(/tree-role-skill/);
	});
});
