/**
 * BandComposer tests.
 *
 * The fake ShellTheme keeps `fg`/`bg`/`style` as identity so rows are plain text; the gutter is
 * `╰─ ` and the default metrics use a 3-column hanging indent, matching the UX spec.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { BandComposer } from "../../src/app/composer/band.ts";
import type { ComposerFacts } from "../../src/app/facts.ts";
import type { ShellColor, ShellTheme } from "../../src/app/theme/contract.ts";
import { DEFAULT_SHELL_METRICS } from "../../src/app/theme/metrics.ts";
import { DEFAULT_SHELL_STRINGS } from "../../src/app/theme/strings.ts";
import type { AutocompleteProvider } from "../../src/autocomplete.ts";
import { FAKE_CURSOR_END, FAKE_CURSOR_START, type TUI } from "../../src/tui.ts";
import { TuiMainScreen } from "../../src/tui-main-screen.ts";
import { visibleWidth } from "../../src/utils.ts";
import { VirtualTerminal } from "../virtual-terminal.ts";

function createTestTUI(cols = 80, rows = 24): TUI {
	return new TuiMainScreen(new VirtualTerminal(cols, rows));
}

/** Remove the zero-width fake-cursor markers without pinning the cursor glyph. */
function stripFakeCursor(text: string): string {
	return text.replaceAll(FAKE_CURSOR_START, "").replaceAll(FAKE_CURSOR_END, "");
}

async function flushAutocomplete(): Promise<void> {
	await Promise.resolve();
	await new Promise((resolve) => setImmediate(resolve));
}

function symbols(): ShellTheme["symbols"] {
	return {
		separator: "│",
		gutter: "╰─ ",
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

function createTheme(): ShellTheme {
	return {
		fg: (_role, text) => text,
		bg: (_role, text) => text,
		style: (text) => text,
		rgb: () => ({ r: 0, g: 0, b: 0 }),
		colorMode: "none",
		symbols: symbols(),
		effects: { gradient: false, shimmer: false, gaugeGradient: false },
	};
}

/** Identity theme that records every `fg` role in draw order. */
function recordingTheme(): { theme: ShellTheme; roles: ShellColor[] } {
	const roles: ShellColor[] = [];
	const base = createTheme();
	return {
		roles,
		theme: {
			...base,
			fg: (role, text) => {
				roles.push(role);
				return text;
			},
		},
	};
}

function applyCompletion(
	lines: string[],
	cursorLine: number,
	cursorCol: number,
	item: { value: string },
	prefix: string,
): { lines: string[]; cursorLine: number; cursorCol: number } {
	const line = lines[cursorLine] || "";
	const before = line.slice(0, cursorCol - prefix.length);
	const after = line.slice(cursorCol);
	const newLines = [...lines];
	newLines[cursorLine] = before + item.value + after;
	return { lines: newLines, cursorLine, cursorCol: cursorCol - prefix.length + item.value.length };
}

function suggestionsProvider(values: string[]): AutocompleteProvider {
	return {
		getSuggestions: async () => ({
			items: values.map((value) => ({ value, label: value.replace(/^\//, "") })),
			prefix: "/",
		}),
		applyCompletion,
	};
}

function renderRows(composer: BandComposer, width = 40): string[] {
	return composer.render(width).map(stripFakeCursor);
}

test("first row uses the gutter, following rows use the hanging indent", () => {
	const composer = new BandComposer(createTestTUI(), createTheme(), DEFAULT_SHELL_STRINGS, DEFAULT_SHELL_METRICS);

	const emptyRows = renderRows(composer);
	assert.ok(emptyRows[0]!.startsWith("╰─ "));
	assert.ok(emptyRows[0]!.includes("Ask anything…"));

	composer.editor.setText("第一行\n第二行");
	const rows = renderRows(composer);
	assert.ok(rows[0]!.startsWith("╰─ 第一行"));
	assert.ok(rows[1]!.startsWith("   第二行"));
	for (const row of rows) assert.ok(visibleWidth(row) <= 40, JSON.stringify(row));
});

test("bash uses the success gutter role; normal and thinking use accent", () => {
	const modes: Array<[ComposerFacts["mode"], ShellColor]> = [
		["bash", "success"],
		["normal", "accent"],
		["thinking", "accent"],
	];

	for (const [mode, expected] of modes) {
		const recorded = recordingTheme();
		const composer = new BandComposer(createTestTUI(), recorded.theme, DEFAULT_SHELL_STRINGS, DEFAULT_SHELL_METRICS, {
			facts: { mode },
		});
		recorded.roles.length = 0;

		composer.render(40);

		assert.ok(recorded.roles.includes(expected), `${mode} should use ${expected}`);
		assert.ok(
			!recorded.roles.includes(mode === "bash" ? "accent" : "success"),
			`${mode} should not use the other role`,
		);
	}
});

test("narrow width truncates the placeholder and keeps every row within width", () => {
	const composer = new BandComposer(createTestTUI(), createTheme(), DEFAULT_SHELL_STRINGS, DEFAULT_SHELL_METRICS);

	const rows = composer.render(10);
	for (const row of rows) assert.ok(visibleWidth(row) <= 10, JSON.stringify(row));
	assert.ok(!rows.map(stripFakeCursor).join("\n").includes("Ask anything…"));
});

test("autocomplete menu rows render above the gutter-prefixed text row", async () => {
	const composer = new BandComposer(createTestTUI(), createTheme(), DEFAULT_SHELL_STRINGS, DEFAULT_SHELL_METRICS, {
		autocompleteProvider: suggestionsProvider(["/command-0", "/command-1", "/command-2"]),
	});

	composer.handleInput("/");
	await flushAutocomplete();

	const rows = renderRows(composer);
	const menuRows = composer.editor.renderedAutocompleteHeight;
	assert.strictEqual(menuRows, 3);
	assert.strictEqual(rows.length, menuRows + 1);
	for (let index = 0; index < menuRows; index++) {
		assert.ok(rows[index]!.startsWith(" ".repeat(DEFAULT_SHELL_METRICS.hangingIndent)));
	}
	assert.ok(rows[menuRows]!.startsWith("╰─ "));
	assert.ok(rows.slice(0, menuRows).some((row) => row.includes("command-0")));
});

test("setFacts switches the placeholder to the bash placeholder", () => {
	const composer = new BandComposer(createTestTUI(), createTheme(), DEFAULT_SHELL_STRINGS, DEFAULT_SHELL_METRICS);

	assert.ok(renderRows(composer)[0]!.includes(DEFAULT_SHELL_STRINGS.placeholder));

	composer.setFacts({ mode: "bash" });
	assert.ok(renderRows(composer)[0]!.includes(DEFAULT_SHELL_STRINGS.bashPlaceholder));

	composer.setFacts({ mode: "normal" });
	assert.ok(renderRows(composer)[0]!.includes(DEFAULT_SHELL_STRINGS.placeholder));
});

test("setStrings updates the placeholder", () => {
	const composer = new BandComposer(createTestTUI(), createTheme(), DEFAULT_SHELL_STRINGS, DEFAULT_SHELL_METRICS);

	composer.setStrings({ ...DEFAULT_SHELL_STRINGS, placeholder: "Type a prompt", bashPlaceholder: "Run something" });
	assert.ok(renderRows(composer)[0]!.includes("Type a prompt"));

	composer.setFacts({ mode: "bash" });
	assert.ok(renderRows(composer)[0]!.includes("Run something"));
});

test("setMetrics and the editor height setter change the visible height", () => {
	const composer = new BandComposer(
		createTestTUI(80, 40),
		createTheme(),
		DEFAULT_SHELL_STRINGS,
		DEFAULT_SHELL_METRICS,
	);
	composer.editor.setText(Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n"));

	assert.strictEqual(composer.render(40).length, 12);

	composer.setMetrics({ ...DEFAULT_SHELL_METRICS, composerMaxHeightRatio: 0.5 });
	assert.strictEqual(composer.render(40).length, 20);

	composer.editor.setMaxHeightRatio(0.3);
	assert.strictEqual(composer.render(40).length, 12);
});

test("setAutocompleteProvider is honored at runtime", async () => {
	const composer = new BandComposer(createTestTUI(), createTheme(), DEFAULT_SHELL_STRINGS, DEFAULT_SHELL_METRICS);
	composer.setAutocompleteProvider(suggestionsProvider(["/alpha", "/beta"]));

	composer.handleInput("/");
	await flushAutocomplete();

	const rows = renderRows(composer);
	assert.strictEqual(composer.editor.renderedAutocompleteHeight, 2);
	assert.ok(rows.slice(0, 2).some((row) => row.includes("alpha")));
});

test("CJK text stays within width and keeps the gutter aligned", () => {
	const composer = new BandComposer(createTestTUI(), createTheme(), DEFAULT_SHELL_STRINGS, DEFAULT_SHELL_METRICS);
	composer.editor.setText("第一行\n第二行");

	const rows = renderRows(composer);
	for (const row of rows) assert.ok(visibleWidth(row) <= 40, JSON.stringify(row));

	// Gutter (3 columns) + 第一行 (6 columns).
	assert.strictEqual(visibleWidth(rows[0]!.slice(0, 6)), 9);
	assert.ok(rows[0]!.startsWith("╰─ 第一行"));
	// Hanging indent (3 columns) + 第二行 (6 columns).
	assert.strictEqual(visibleWidth(rows[1]!.slice(0, 6)), 9);
	assert.ok(rows[1]!.startsWith("   第二行"));
});

test("a hanging indent wider than the gutter keeps text within width", () => {
	const composer = new BandComposer(createTestTUI(), createTheme(), DEFAULT_SHELL_STRINGS, DEFAULT_SHELL_METRICS);
	composer.setMetrics({ ...DEFAULT_SHELL_METRICS, hangingIndent: 5 });
	composer.editor.setText("one\ntwo");

	const rows = renderRows(composer);
	assert.ok(rows[0]!.startsWith("╰─ "));
	assert.ok(rows[0]!.includes("one"));
	assert.ok(rows[1]!.startsWith("     "));
	assert.ok(rows[1]!.includes("two"));
	for (const row of rows) assert.ok(visibleWidth(row) <= 40, JSON.stringify(row));
});
