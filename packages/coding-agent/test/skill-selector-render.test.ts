import { visibleWidth } from "@openzenhq/pi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import { createSyntheticSourceInfo } from "../src/core/source-info.ts";
import type { SkillSelectorItem } from "../src/modes/interactive/components/skill-selector-model.ts";
import {
	renderGroupHeader,
	renderSkillPreview,
	renderSkillRow,
} from "../src/modes/interactive/components/skill-selector-render.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

beforeAll(() => initTheme("dark"));

const item: SkillSelectorItem = {
	skill: {
		name: "frontend-design",
		description: "Build distinctive, production-grade interfaces with a strong aesthetic point of view.",
		filePath: "/work/.openzen/skills/frontend-design/SKILL.md",
		baseDir: "/work/.openzen/skills/frontend-design",
		sourceInfo: createSyntheticSourceInfo("/work/.openzen/skills/frontend-design/SKILL.md", {
			source: "local",
			scope: "project",
		}),
		disableModelInvocation: false,
	},
	group: "project",
	groupLabel: "Project",
	scopeTag: "p",
	manual: false,
	displayPath: ".openzen/skills/frontend-design/SKILL.md",
	tokenEstimate: 1200,
	searchText: "frontend-design Build distinctive, production-grade interfaces",
};

describe("renderSkillRow", () => {
	it("marks the highlighted row with a text prefix, not color alone", () => {
		const line = stripAnsi(
			renderSkillRow(item, {
				highlighted: true,
				checked: false,
				width: 80,
				showDescription: true,
				showScopeTag: false,
			}),
		);
		expect(line).toContain("frontend-design");
		expect(line).toContain("Build distinctive");
		expect(line.startsWith("❯")).toBe(true);
	});
	it("marks checked rows with a text marker", () => {
		const line = stripAnsi(
			renderSkillRow(item, {
				highlighted: false,
				checked: true,
				width: 60,
				showDescription: true,
				showScopeTag: false,
			}),
		);
		expect(line).toContain("✓");
		expect(line.startsWith("  ")).toBe(true);
	});
	it("leaves unchecked rows without the marker", () => {
		const line = stripAnsi(
			renderSkillRow(item, {
				highlighted: false,
				checked: false,
				width: 60,
				showDescription: true,
				showScopeTag: false,
			}),
		);
		expect(line).not.toContain("✓");
	});
	it("hides the description when asked", () => {
		const line = stripAnsi(
			renderSkillRow(item, {
				highlighted: false,
				checked: false,
				width: 60,
				showDescription: false,
				showScopeTag: true,
			}),
		);
		expect(line).toContain("frontend-design");
		expect(line).toContain("[p]");
		expect(line).not.toContain("Build distinctive");
	});
	it("never exceeds the requested width", () => {
		for (const width of [20, 40, 80, 120]) {
			expect(
				visibleWidth(
					renderSkillRow(item, {
						highlighted: false,
						checked: false,
						width,
						showDescription: true,
						showScopeTag: true,
					}),
				),
			).toBeLessThanOrEqual(width);
		}
	});
});

describe("renderGroupHeader", () => {
	it("renders uppercase label with count", () => {
		expect(stripAnsi(renderGroupHeader("Project", 4, 40))).toBe("PROJECT · 4");
	});
});

describe("renderSkillPreview", () => {
	it("contains name, path, tokens, description, and hint", () => {
		const text = stripAnsi(renderSkillPreview(item, 60, "enter run").join("\n"));
		expect(text).toContain("frontend-design");
		expect(text).toContain(".openzen/skills/frontend-design/SKILL.md");
		expect(text).toContain("~1.2k tokens");
		expect(text).toContain("Build distinctive");
		expect(text).toContain("enter run");
	});
	it("wraps long descriptions and caps them with an ellipsis", () => {
		const long = { ...item, skill: { ...item.skill, description: "word ".repeat(200).trim() } };
		const lines = renderSkillPreview(long, 36, "enter run");
		expect(lines.length).toBeLessThanOrEqual(18);
		expect(stripAnsi(lines.join("\n"))).toContain("…");
	});
	it("keeps every preview line within the requested width", () => {
		for (const width of [34, 40, 42]) {
			for (const line of renderSkillPreview(item, width, "enter run")) {
				expect(visibleWidth(line)).toBeLessThanOrEqual(width - 2);
			}
		}
	});
	it("keeps the end of a long path instead of only the file name", () => {
		const text = stripAnsi(renderSkillPreview(item, 34, "enter run").join("\n"));
		expect(text).toContain("frontend-design/SKILL.md");
	});

	it("adds one ellipsis, not two, when the description is cut", () => {
		// One unbreakable run: the wrapped line itself has to be clipped, which is where the
		// extra ellipsis used to be appended on top of the truncation marker.
		const long = { ...item, skill: { ...item.skill, description: "x".repeat(200) } };
		const text = stripAnsi(renderSkillPreview(long, 34, "enter insert").join("\n"));
		expect(text).toContain("…");
		expect(text).not.toContain("……");
	});
});
