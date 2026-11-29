import { setKeybindings } from "@openzenhq/pi-tui";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { ThinkingSelectorComponent } from "../src/modes/interactive/components/thinking-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe("thinking selector", () => {
	beforeAll(() => {
		initTheme("dark");
	});

	beforeEach(() => {
		setKeybindings(new KeybindingsManager());
	});

	it("keeps the current thinking level marked while browsing", () => {
		const selector = new ThinkingSelectorComponent(
			"medium",
			["medium", "high"],
			() => {},
			() => {},
		);
		const getLevelRow = (level: string): string | undefined =>
			selector
				.getSelectList()
				.render(80)
				.map((line) => stripAnsi(line))
				.find((line) => line.includes(level));

		expect(selector.getSelectList().getSelectedItem()?.label).toBe("✓ medium");
		expect(getLevelRow("medium")?.startsWith("→ ✓ medium")).toBe(true);
		selector.handleInput("\x1b[B");
		expect(getLevelRow("medium")?.startsWith("  ✓ medium")).toBe(true);
		expect(getLevelRow("high")?.startsWith("→   high")).toBe(true);
	});

	it("sets the default on Enter and keeps the temporary binding session-only", () => {
		setKeybindings(new KeybindingsManager({ "app.thinking.temporary": "ctrl+r" }));
		const setAsDefault = vi.fn();
		const setTemporary = vi.fn();
		const selector = new ThinkingSelectorComponent(
			"medium",
			["medium", "high"],
			setAsDefault,
			() => {},
			setTemporary,
		);

		const rendered = stripAnsi(selector.render(80).join("\n"));
		expect(rendered).toContain("Enter to set as default");
		expect(rendered).toContain("Ctrl+R for this session only");
		selector.handleInput("\x13"); // Ctrl+S, the default temporary binding
		expect(setTemporary).not.toHaveBeenCalled();
		expect(setAsDefault).not.toHaveBeenCalled();
		selector.handleInput("\x12"); // Ctrl+R, the configured temporary binding
		expect(setTemporary).toHaveBeenCalledWith("medium");
		expect(setAsDefault).not.toHaveBeenCalled();
		selector.handleInput("\r"); // Enter
		expect(setAsDefault).toHaveBeenCalledWith("medium");
	});
});
