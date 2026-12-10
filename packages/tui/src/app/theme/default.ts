/**
 * The plain, colorless default shell theme.
 *
 * It is a safe baseline for hosts and tests: `fg`/`bg`/`style` are identity functions, `rgb` is
 * zero, color effects are off, and `colorMode` is `"none"`. The symbols are unicode so the band,
 * activity lane, and composer still draw their shapes. Hosts replace the whole theme through
 * `setOptions({ theme })` with their own semantic colors.
 */

import type { ShellTheme } from "./contract.ts";

export const DEFAULT_SHELL_THEME: ShellTheme = {
	fg: (_role, text) => text,
	bg: (_role, text) => text,
	style: (text) => text,
	rgb: () => ({ r: 0, g: 0, b: 0 }),
	colorMode: "none",
	symbols: {
		separator: "│",
		gutter: "╰─ ",
		gaugeFull: "█",
		gaugeEmpty: "░",
		spinner: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
		queue: "⏎",
		moreAbove: "↑",
		moreBelow: "↓",
		approvalDot: "●",
		bullet: "·",
		ellipsis: "…",
		prompt: ">",
	},
	effects: {
		gradient: false,
		shimmer: false,
		gaugeGradient: false,
	},
};
