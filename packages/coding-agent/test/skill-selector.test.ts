import { setKeybindings, type TUI, visibleWidth } from "@openzenhq/pi-tui";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_DIR_NAME } from "../src/config.ts";
import { KEYBINDINGS, KeybindingsManager } from "../src/core/keybindings.ts";
import type { Skill } from "../src/core/skills.ts";
import { createSyntheticSourceInfo } from "../src/core/source-info.ts";
import { SkillSelectorComponent } from "../src/modes/interactive/components/skill-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

beforeAll(() => initTheme("dark"));
beforeEach(() => setKeybindings(new KeybindingsManager()));

function makeSkill(name: string, scope: "project" | "user" | "temporary" = "project"): Skill {
	return {
		name,
		description: `${name} description`,
		filePath: `/work/.openzen/skills/${name}/SKILL.md`,
		baseDir: `/work/.openzen/skills/${name}`,
		sourceInfo: createSyntheticSourceInfo(`/work/.openzen/skills/${name}/SKILL.md`, { source: "local", scope }),
		disableModelInvocation: false,
	};
}

function makeSelector(
	skills: Skill[],
	overrides: Partial<ConstructorParameters<typeof SkillSelectorComponent>[0]> = {},
): SkillSelectorComponent {
	return new SkillSelectorComponent({
		skills,
		cwd: "/work",
		home: "/home/me",
		agentDir: "/home/me/.openzen/agent",
		tui: { requestRender: () => {} } as unknown as TUI,
		onInsert: vi.fn(),
		onCancel: vi.fn(),
		...overrides,
	});
}

describe("SkillSelectorComponent rendering", () => {
	it("renders a title, search input, group headers, and the highlighted row", () => {
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta"), makeSkill("gamma", "user")]);
		const text = stripAnsi(selector.render(120).join("\n"));
		expect(text).toContain("Skills");
		expect(text).toContain("PROJECT · 2");
		expect(text).toContain("USER · 1");
		expect(text).toContain("alpha");
		expect(selector.getSearchInput().getValue()).toBe("");
	});

	it("does not pad a short list to twelve rows", () => {
		const selector = makeSelector([makeSkill("alpha")]);
		expect(selector.render(120).length).toBeLessThan(20);
	});

	it("uses a registered keybinding id for the multi-select action", () => {
		expect(KEYBINDINGS["app.skills.toggle"].defaultKeys).toBe("tab");
	});
});

describe("SkillSelectorComponent responsive layout", () => {
	it("shows the preview pane at 120 columns", () => {
		const text = stripAnsi(
			makeSelector([makeSkill("alpha")])
				.render(120)
				.join("\n"),
		);
		expect(text).toContain("│");
		expect(text).toContain(".openzen/skills/alpha/SKILL.md");
		expect(text).toContain("insert");
	});

	it("hides the preview below 100 columns", () => {
		const text = stripAnsi(
			makeSelector([makeSkill("alpha")])
				.render(99)
				.join("\n"),
		);
		expect(text).not.toContain("│");
		expect(text).not.toContain("SKILL.md");
	});

	it("hides descriptions below 60 columns", () => {
		const text = stripAnsi(
			makeSelector([makeSkill("alpha")])
				.render(50)
				.join("\n"),
		);
		expect(text).toContain("alpha");
		expect(text).not.toContain("alpha description");
	});

	it("keeps every line within the render width", () => {
		for (const width of [40, 60, 80, 120, 200]) {
			for (const line of makeSelector([makeSkill("alpha"), makeSkill("beta")]).render(width)) {
				expect(visibleWidth(line)).toBeLessThanOrEqual(width);
			}
		}
	});

	it("keeps the frame height stable while the preview content changes", () => {
		const short = makeSkill("alpha");
		short.description = "Short.";
		const long = makeSkill("beta");
		long.description = "word ".repeat(120).trim();
		const selector = makeSelector([short, long]);

		const before = selector.render(120).length;
		selector.handleInput("\x1b[B");
		expect(selector.getHighlightedSkill()?.name).toBe("beta");
		const after = selector.render(120).length;

		expect(after).toBe(before);
	});

	it("reserves room for the preview when the list is short", () => {
		const lines = makeSelector([makeSkill("alpha")]).render(120);
		expect(lines.length).toBeGreaterThanOrEqual(17);
	});
});

describe("SkillSelectorComponent interaction", () => {
	it("starts with the skills already present in the editor checked", () => {
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta")], {
			initialChecked: ["beta", "missing"],
		});
		expect(selector.getCheckedSkillNames()).toEqual(["beta"]);
		expect(stripAnsi(selector.render(120).join("\n"))).toContain("1 checked");
	});

	it("counts filtered rows in the scroll hint while searching", () => {
		const skills = [
			...Array.from({ length: 20 }, (_, i) => makeSkill(`a${String(i).padStart(2, "0")}`)),
			...Array.from({ length: 10 }, (_, i) => makeSkill(`b${String(i).padStart(2, "0")}`)),
		];
		const selector = makeSelector(skills);
		selector.handleInput("a");
		const text = stripAnsi(selector.render(120).join("\n"));
		expect(text).toContain("/20)");
		expect(text).not.toContain("/30)");
	});

	it("keeps typing at the end of a prefilled search", () => {
		const selector = makeSelector([makeSkill("review")], { initialQuery: "rev" });
		selector.handleInput("i");
		expect(selector.getSearchInput().getValue()).toBe("revi");
	});

	it("filters as the user types and updates the count", () => {
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta"), makeSkill("gamma", "user")]);
		for (const char of "gam") selector.handleInput(char);
		const text = stripAnsi(selector.render(120).join("\n"));
		expect(text).toContain('1/3 · "gam"');
		expect(text).toContain("gamma");
		expect(text).not.toContain("PROJECT");
	});

	it("shows the no-match state", () => {
		const selector = makeSelector([makeSkill("alpha")]);
		for (const char of "zzz") selector.handleInput(char);
		expect(stripAnsi(selector.render(120).join("\n"))).toContain('No skills match "zzz"');
	});

	it("moves the cursor over items but never group headers", () => {
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta"), makeSkill("gamma", "user")]);
		selector.handleInput("\x1b[B"); // down
		expect(selector.getHighlightedSkill()?.name).toBe("beta");
		selector.handleInput("\x1b[B"); // down across the USER header
		expect(selector.getHighlightedSkill()?.name).toBe("gamma");
	});

	it("wraps the cursor at both ends", () => {
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta")]);
		selector.handleInput("\x1b[A"); // up from alpha
		expect(selector.getHighlightedSkill()?.name).toBe("beta");
		selector.handleInput("\x1b[B");
		expect(selector.getHighlightedSkill()?.name).toBe("alpha");
	});

	it("pages with PageDown", () => {
		const skills = Array.from({ length: 30 }, (_, i) => makeSkill(`s${String(i).padStart(2, "0")}`));
		const selector = makeSelector(skills);
		selector.handleInput("\x1b[6~"); // page down
		expect(selector.getHighlightedSkill()?.name).not.toBe("s00");
	});

	it("checks the highlighted skill and advances the cursor", () => {
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta")]);
		selector.handleInput("\t");
		expect(selector.getCheckedSkillNames()).toEqual(["alpha"]);
		expect(selector.getHighlightedSkill()?.name).toBe("beta");
		const text = stripAnsi(selector.render(120).join("\n"));
		expect(text).toContain("1 checked");
		expect(text).toContain("✓");
	});

	it("unchecks the highlighted skill when it is checked again", () => {
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta")]);
		selector.handleInput("\t"); // check alpha, cursor moves to beta
		selector.handleInput("\x1b[A"); // back to alpha
		selector.handleInput("\t"); // uncheck alpha
		expect(selector.getCheckedSkillNames()).toEqual([]);
		// Checking and unchecking both advance, as docs/skills.md describes.
		expect(selector.getHighlightedSkill()?.name).toBe("beta");
	});

	it("keeps checks across query changes", () => {
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta"), makeSkill("gamma", "user")]);
		selector.handleInput("\t"); // check alpha
		for (const char of "gam") selector.handleInput(char);
		expect(selector.getCheckedSkillNames()).toEqual(["alpha"]);
	});

	it("inserts the highlighted skill on Enter when nothing is checked", () => {
		const onInsert = vi.fn();
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta")], { onInsert });
		selector.handleInput("\r");
		expect(onInsert).toHaveBeenCalledWith(["alpha"]);
	});

	it("inserts every checked skill in list order on Enter", () => {
		const onInsert = vi.fn();
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta"), makeSkill("gamma")], { onInsert });
		selector.handleInput("\x1b[B"); // beta
		selector.handleInput("\t"); // check beta, cursor advances to gamma
		selector.handleInput("\x1b[A"); // beta
		selector.handleInput("\x1b[A"); // alpha
		selector.handleInput("\t"); // check alpha, cursor advances to beta
		selector.handleInput("\r");
		expect(onInsert).toHaveBeenCalledWith(["alpha", "beta"]);
	});

	it("inserts once even when Enter is pressed twice", () => {
		const onInsert = vi.fn();
		const selector = makeSelector([makeSkill("alpha")], { onInsert });
		selector.handleInput("\r");
		selector.handleInput("\r");
		expect(onInsert).toHaveBeenCalledTimes(1);
	});

	it("invokes onCancel on Escape", () => {
		const onCancel = vi.fn();
		const selector = makeSelector([makeSkill("alpha")], { onCancel });
		selector.handleInput("\x1b");
		expect(onCancel).toHaveBeenCalledTimes(1);
	});

	it("moves the cursor on mouse wheel", () => {
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta")]);
		selector.handleMouse({
			type: "wheel",
			button: "none",
			x: 1,
			y: 1,
			screenX: 1,
			screenY: 1,
			width: 80,
			height: 20,
			shift: false,
			alt: false,
			ctrl: false,
			wheelDelta: 1,
		});
		expect(selector.getHighlightedSkill()?.name).toBe("beta");
	});

	it("ignores clicks on the preview column", () => {
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta")]);
		selector.render(120);
		selector.handleMouse({
			type: "click",
			button: "left",
			x: 100,
			y: 8,
			screenX: 100,
			screenY: 8,
			width: 120,
			height: 20,
			shift: false,
			alt: false,
			ctrl: false,
		});
		expect(selector.getCheckedSkillNames()).toEqual([]);
	});

	it("ignores clicks on the scroll counter line", () => {
		const skills = Array.from({ length: 30 }, (_, i) => makeSkill(`s${String(i).padStart(2, "0")}`));
		const selector = makeSelector(skills);
		selector.render(80);
		// The counter line sits directly below the 12-row window.
		selector.handleMouse({
			type: "click",
			button: "left",
			x: 1,
			y: 6 + 12,
			screenX: 1,
			screenY: 18,
			width: 80,
			height: 24,
			shift: false,
			alt: false,
			ctrl: false,
		});
		expect(selector.getCheckedSkillNames()).toEqual([]);
	});

	it("checks a skill on left click", () => {
		const selector = makeSelector([makeSkill("alpha"), makeSkill("beta")]);
		// Mouse rows are resolved against the last rendered frame, as in the running TUI.
		selector.render(80);
		selector.handleMouse({
			type: "click",
			button: "left",
			x: 1,
			y: 8,
			screenX: 1,
			screenY: 8,
			width: 80,
			height: 20,
			shift: false,
			alt: false,
			ctrl: false,
		});
		expect(selector.getCheckedSkillNames()).toEqual(["beta"]);
	});
});

describe("SkillSelectorComponent empty states", () => {
	it("shows both skill directories when no skills exist", () => {
		const text = stripAnsi(makeSelector([]).render(120).join("\n"));
		expect(text).toContain("No skills found");
		expect(text).toContain(`${CONFIG_DIR_NAME}/skills`);
		expect(text).toContain(`${CONFIG_DIR_NAME}/agent/skills`);
		expect(text).toContain("/reload");
	});

	it("offers only the close hint when there is nothing to select", () => {
		const text = stripAnsi(makeSelector([]).render(120).join("\n"));
		expect(text).toContain("close");
		expect(text).not.toContain("Tab select");
		expect(text).not.toContain("Enter insert");
	});

	it("uses forward slashes in the guidance paths on Windows-style cwd", () => {
		const selector = makeSelector([], { cwd: "C:\\work", agentDir: "C:\\Users\\me\\.openzen\\agent" });
		const text = stripAnsi(selector.render(120).join("\n"));
		expect(text).toContain("C:/work/");
		expect(text).not.toContain("C:\\work/");
		expect(text).toContain("C:/Users/me/.openzen/agent/skills");
	});

	it("shows a warning count when diagnostics exist", () => {
		const selector = makeSelector([makeSkill("alpha")], {
			diagnostics: [{ type: "collision", message: "duplicate", path: "/x/SKILL.md" }],
		});
		expect(stripAnsi(selector.render(120).join("\n"))).toContain("1 skill warning");
	});
});
