import { setKeybindings } from "@openzenhq/pi-tui";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type { Skill } from "../src/core/skills.ts";
import { createSyntheticSourceInfo } from "../src/core/source-info.ts";
import type { SkillSelectorComponent } from "../src/modes/interactive/components/skill-selector.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

beforeAll(() => initTheme("dark"));
beforeEach(() => setKeybindings(new KeybindingsManager()));

function makeSkill(name: string): Skill {
	return {
		name,
		description: `${name} description`,
		filePath: `/work/.openzen/skills/${name}/SKILL.md`,
		baseDir: `/work/.openzen/skills/${name}`,
		sourceInfo: createSyntheticSourceInfo(`/work/.openzen/skills/${name}/SKILL.md`, {
			source: "local",
			scope: "project",
		}),
		disableModelInvocation: false,
	};
}

const skills = [makeSkill("alpha"), makeSkill("beta")];

describe("skills picker wiring", () => {
	it("opens from the editor with existing skill commands checked", () => {
		const editor = {
			text: "/skill:alpha do it",
			setText: vi.fn((value: string) => {
				editor.text = value;
			}),
			getText: () => editor.text,
			getExpandedText: () => undefined,
		};
		let component: SkillSelectorComponent | undefined;
		const fakeThis = {
			session: { resourceLoader: { getSkills: () => ({ skills, diagnostics: [] }) } },
			sessionManager: { getCwd: () => "/work" },
			ui: { requestRender: () => {} },
			editor,
			showSelector: (create: (done: () => void) => { component: SkillSelectorComponent }) => {
				component = create(() => {}).component;
			},
		};

		(
			InteractiveMode.prototype as unknown as {
				showSkillsSelector(this: typeof fakeThis, initialQuery?: string, existingText?: string): void;
			}
		).showSkillsSelector.call(fakeThis, undefined, editor.text);

		expect(component?.getCheckedSkillNames()).toEqual(["alpha"]);
		component?.handleInput("\x1b[B"); // move to beta
		component?.handleInput("\t"); // check beta
		component?.handleInput("\r"); // insert both, keep the request

		expect(editor.text).toBe("/skill:alpha /skill:beta do it");
	});

	it("reads the current editor text when opening from the keybinding", () => {
		const show = vi.fn();
		const fakeThis = {
			editor: { getText: () => "/skill:alpha do it", getExpandedText: () => undefined },
			showSkillsSelector: show,
		};

		(
			InteractiveMode.prototype as unknown as {
				openSkillsPicker(this: typeof fakeThis): void;
			}
		).openSkillsPicker.call(fakeThis);

		expect(show).toHaveBeenCalledWith(undefined, "/skill:alpha do it");
	});
});
