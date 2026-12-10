/**
 * Welcome card tests: lockup degradation, centering, tip/hints, intro gradient, and ASCII/no-color.
 *
 * Node built-ins only. The plain fake theme keeps `fg`/`bg`/`style` as identity so rows compare as
 * plain text; the gradient theme returns distinct RGB stops and truecolor mode so the intro phase
 * can be compared without asserting exact ANSI bytes.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { WelcomeFacts } from "../../src/app/facts.ts";
import type { ShellColor, ShellRgb, ShellTheme } from "../../src/app/theme/contract.ts";
import { WelcomeCard } from "../../src/app/welcome/card.ts";
import { visibleWidth } from "../../src/utils.ts";

const MARK: readonly string[] = ["   ██████   ", " ██      ██ ", "██        ██", " ██      ██ ", "   ██████   "];
const WORDMARK: readonly string[] = [
	"▄▀▀▄ █▀▀▄ ▄▀▀▄ █▀▀▄ ▀▀▀█ ▄▀▀▄ █▀▀▄",
	"█  █ █▄▄▀ █▀▀  █  █  ▄▀  █▀▀  █  █",
	"▀▄▄▀ █    ▀▄▄▀ ▀  ▀ █▄▄▄ ▀▄▄▀ ▀  ▀",
];
const TIP = "Type / to browse every command.";

function symbols(): ShellTheme["symbols"] {
	return {
		separator: "│",
		gutter: " ",
		gaugeFull: "█",
		gaugeEmpty: "░",
		spinner: ["⠋"],
		queue: "⏎",
		moreAbove: "↑",
		moreBelow: "↓",
		approvalDot: "●",
		bullet: "·",
		ellipsis: "…",
		prompt: ">",
	};
}

function baseTheme(overrides: Partial<ShellTheme> = {}): ShellTheme {
	return {
		fg: (_role, text) => text,
		bg: (_role, text) => text,
		style: (text) => text,
		rgb: () => ({ r: 0, g: 0, b: 0 }),
		colorMode: "none",
		symbols: symbols(),
		effects: { gradient: false, shimmer: false, gaugeGradient: false },
		...overrides,
	};
}

const STOPS: Record<"accent" | "link" | "success", ShellRgb> = {
	accent: { r: 255, g: 0, b: 0 },
	link: { r: 0, g: 255, b: 0 },
	success: { r: 0, g: 0, b: 255 },
};

function gradientTheme(): ShellTheme {
	return baseTheme({
		colorMode: "truecolor",
		effects: { gradient: true, shimmer: false, gaugeGradient: false },
		rgb: (role: ShellColor) => {
			if (role === "accent" || role === "link" || role === "success") return STOPS[role];
			return { r: 0, g: 0, b: 0 };
		},
	});
}

const plainTheme = baseTheme();

function welcomeFacts(overrides: Partial<WelcomeFacts> = {}): WelcomeFacts {
	return {
		version: "1.2.3",
		name: "openzen",
		mark: MARK,
		wordmark: WORDMARK,
		tip: TIP,
		hints: "COLLAPSED HINTS",
		expandedHints: "EXPANDED HINTS",
		...overrides,
	};
}

test("narrow width drops the wordmark before the mark, then falls back to text", () => {
	const card = new WelcomeCard(welcomeFacts(), plainTheme);

	assert.equal(card.render(60).join("\n").includes("▄▀▀▄"), true);
	assert.equal(card.render(40).join("\n").includes("▄▀▀▄"), false);
	assert.equal(card.render(40).join("\n").includes("██████"), true);

	const narrow = card.render(12).join("\n");
	assert.ok(narrow.includes("openzen"));
	assert.equal(narrow.includes("██████"), false);
});

test("every row fits and the widest block is centered at 40, 60, and 80 columns", () => {
	const card = new WelcomeCard(welcomeFacts(), plainTheme);

	for (const width of [40, 60, 80]) {
		const rows = card.render(width);
		assert.ok(rows.length > 0);
		for (const row of rows) {
			assert.ok(visibleWidth(row) <= width, `${width}: row overflows: ${JSON.stringify(row)}`);
		}

		const widest = rows.reduce((best, row) => (visibleWidth(row) > visibleWidth(best) ? row : best));
		const left = widest.length - widest.trimStart().length;
		const right = width - visibleWidth(widest);
		assert.ok(Math.abs(left - right) <= 1, `${width}: left=${left} right=${right}`);
	}
});

test("the version sits beside the wordmark", () => {
	const card = new WelcomeCard(welcomeFacts(), plainTheme);
	const rows = card.render(80);

	assert.ok(rows.join("\n").includes("v1.2.3"));
	for (const row of rows) assert.ok(visibleWidth(row) <= 80);
});

test("the tip stays on one line at 80 columns and hides below 50", () => {
	const card = new WelcomeCard(welcomeFacts(), plainTheme);
	const wide = card.render(80);

	assert.equal(wide.filter((row) => row.includes(TIP)).length, 1);
	assert.equal(wide.join("\n").includes("Tip:"), false);
	assert.equal(card.render(49).join("\n").includes(TIP), false);
});

test("hints show at 30 columns and expanded hints replace them", () => {
	const card = new WelcomeCard(welcomeFacts(), plainTheme);

	const collapsed = card.render(30).join("\n");
	assert.ok(collapsed.includes("COLLAPSED HINTS"));
	assert.equal(collapsed.includes("EXPANDED HINTS"), false);

	card.setExpanded(true);
	const expanded = card.render(30).join("\n");
	assert.ok(expanded.includes("EXPANDED HINTS"));
	assert.equal(expanded.includes("COLLAPSED HINTS"), false);
	for (const row of card.render(30)) assert.ok(visibleWidth(row) <= 30);
});

test("blank rows separate the tip and hints sections from the lockup", () => {
	const rows = new WelcomeCard(welcomeFacts(), plainTheme).render(80);
	const tipIndex = rows.findIndex((row) => row.includes(TIP));
	const hintIndex = rows.findIndex((row) => row.includes("COLLAPSED HINTS"));

	assert.ok(tipIndex > 0);
	assert.equal(rows[tipIndex - 1], "");
	assert.ok(hintIndex > 0);
	assert.equal(rows[hintIndex - 1], "");
});

test("intro progress repaints the mark and replays the start state", () => {
	const card = new WelcomeCard(welcomeFacts(), gradientTheme());

	card.setIntroProgress(0);
	const start = card.render(80).slice(0, MARK.length);

	card.setIntroProgress(1);
	const settled = card.render(80).slice(0, MARK.length);
	assert.notEqual(start.join("\n"), settled.join("\n"));
	for (const row of settled) assert.ok(visibleWidth(row) <= 80);

	card.setIntroProgress(0);
	assert.deepEqual(card.render(80).slice(0, MARK.length), start);

	card.invalidate();
	assert.deepEqual(card.render(80).slice(0, MARK.length), start);
});

test("ASCII facts under no color add no ANSI sequences or unicode glyphs", () => {
	const asciiFacts = welcomeFacts({
		mark: ["  __  ", " /  \\ ", "|    |", " \\__/ "],
		wordmark: ["OPENZEN"],
		tip: "Type / for commands.",
		hints: "esc / ! / ctrl+o",
		expandedHints: "esc interrupt / commands / bash / more",
	});
	const card = new WelcomeCard(asciiFacts, baseTheme());
	const rows = card.render(80);
	const output = rows.join("\n");

	assert.equal(output.includes("\x1b["), false);
	assert.equal(/[^\x00-\x7f]/.test(output), false, "no unicode glyphs added by the card");
	for (const row of rows) assert.ok(visibleWidth(row) <= 80);
});

test("resources are never rendered", () => {
	const card = new WelcomeCard(welcomeFacts({ resources: "Loaded 3 skills" }), plainTheme);
	const output = [12, 40, 80].map((width) => card.render(width).join("\n")).join("\n");
	assert.equal(output.includes("Loaded 3 skills"), false);
});

test("setFacts and setTheme refresh the rendered output", () => {
	const card = new WelcomeCard(welcomeFacts(), plainTheme);
	assert.ok(card.render(12).join("\n").includes("openzen"));

	card.setFacts(welcomeFacts({ name: "other" }));
	const renamed = card.render(12).join("\n");
	assert.ok(renamed.includes("other"));
	assert.equal(renamed.includes("openzen"), false);

	card.setTheme(baseTheme({ fg: (_role, text) => `\x1b[31m${text}\x1b[39m` }));
	assert.ok(card.render(80).join("\n").includes("\x1b[31m"));
});

test("renders nothing below six columns", () => {
	const card = new WelcomeCard(welcomeFacts(), plainTheme);
	assert.deepEqual(card.render(5), []);
	assert.deepEqual(card.render(0), []);
});

test("version renders when the wordmark is taller than the mark", () => {
	const card = new WelcomeCard(
		welcomeFacts({ mark: ["██", "██", "██"], wordmark: ["A", "B", "C", "D", "E"] }),
		plainTheme,
	);
	assert.ok(card.render(80).join("\n").includes("v1.2.3"));
});
