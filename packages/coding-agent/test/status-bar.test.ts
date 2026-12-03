import { visibleWidth } from "@openzenhq/pi-tui";
import { beforeAll, describe, expect, it } from "vitest";
import {
	fitStatusRow,
	renderStatusBarRows,
	type StatusBarRow,
	type StatusSegment,
} from "../src/modes/interactive/presentation/status/status-bar.ts";
import { type DesignTokens, resolveDesignTokens } from "../src/modes/interactive/presentation/tokens.ts";
import { getThemeByName, initTheme, theme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function darkTheme() {
	const loaded = getThemeByName("dark");
	if (!loaded) throw new Error("dark theme not found");
	return loaded;
}

function tokens(unicode = true): DesignTokens {
	return resolveDesignTokens({
		width: 80,
		profile: { colorDepth: "truecolor", unicode, host: "unix", tmux: false },
		theme: darkTheme(),
	});
}

function segment(overrides: Partial<StatusSegment> & Pick<StatusSegment, "id" | "text">): StatusSegment {
	return { side: "left", priority: 0, ...overrides };
}

function row(segments: StatusSegment[], overrides: Partial<StatusBarRow> = {}): StatusBarRow {
	return { segments, ...overrides };
}

function renderOne(statusRow: StatusBarRow, width: number, unicode = true): string {
	return renderStatusBarRows([statusRow], width, tokens(unicode))[0] ?? "";
}

beforeAll(() => {
	initTheme("dark");
});

describe("status bar fitting order", () => {
	const segments = [
		segment({ id: "left-a", text: "left-a", priority: 5 }),
		segment({ id: "left-b", text: "left-b", priority: 3 }),
		segment({ id: "right-a", text: "right-a", side: "right", priority: 4 }),
		segment({ id: "right-b", text: "right-b", side: "right", priority: 1 }),
	];

	it("keeps every segment when the full row fits", () => {
		const line = renderOne(row(segments, { minGap: 1 }), 29);
		expect(stripAnsi(line)).toBe("left-a left-b right-a right-b");
	});

	it("drops the lowest priority segment first", () => {
		const line = renderOne(row(segments, { minGap: 1 }), 22);
		expect(stripAnsi(line)).toBe("left-a left-b  right-a");
	});

	it("drops by priority across sides before moving up", () => {
		const line = renderOne(row(segments, { minGap: 1 }), 14);
		expect(stripAnsi(line)).toBe("left-a right-a");
	});

	it("drops the right side first when priorities tie", () => {
		const tied = row(
			[
				segment({ id: "left", text: "left", priority: 2 }),
				segment({ id: "right", text: "right", side: "right", priority: 2 }),
			],
			{ minGap: 1 },
		);
		expect(stripAnsi(renderOne(tied, 9))).toBe("left");
	});

	it("right-aligns a row that only keeps its right side", () => {
		const rightOnly = row(
			[
				segment({ id: "left", text: "L", priority: 0 }),
				segment({ id: "right", text: "RRRR", side: "right", priority: 5 }),
			],
			{ minGap: 1 },
		);
		expect(stripAnsi(renderOne(rightOnly, 5))).toBe(" RRRR");
	});
});

describe("status bar short text", () => {
	it("prefers shortText over dropping a segment", () => {
		const shortened = row(
			[
				segment({ id: "long", text: "abcdefghij", shortText: "abc", priority: 0 }),
				segment({ id: "filler", text: "xxxxx", priority: 1 }),
			],
			{ minGap: 1 },
		);
		expect(stripAnsi(renderOne(shortened, 9))).toBe("abc xxxxx");
	});

	it("drops the segment when shortText still does not fit", () => {
		expect(
			stripAnsi(
				renderOne(
					row(
						[
							segment({ id: "long", text: "abcdefghij", shortText: "abc", priority: 0 }),
							segment({ id: "filler", text: "xxxxx", priority: 1 }),
						],
						{ minGap: 1 },
					),
					8,
				),
			),
		).toBe("xxxxx");
	});
});

describe("status bar elastic segments", () => {
	it("shrinks an elastic segment before dropping it", () => {
		const elastic = row(
			[
				segment({ id: "left", text: "alpha", priority: 10 }),
				segment({
					id: "right",
					text: "bravo-charlie",
					side: "right",
					priority: 0,
					elastic: true,
					minWidth: 4,
					shrink: "tail",
				}),
			],
			{ minGap: 1 },
		);
		expect(stripAnsi(renderOne(elastic, 12))).toBe("alpha bravo…");
	});

	it("keeps the reset bytes when a shrink target fits only zero visible cells", () => {
		const fitted = fitStatusRow(
			row(
				[
					segment({ id: "left", text: "aaaaa", priority: 10 }),
					segment({
						id: "right",
						text: "模模",
						side: "right",
						priority: 0,
						elastic: true,
						minWidth: 0,
						shrink: "tail",
						ellipsis: "",
					}),
				],
				{ minGap: 2 },
			),
			8,
		);
		expect(fitted).toHaveLength(2);
		expect(fitted[1]?.text).toBe("\x1b[0m");
		expect(visibleWidth(fitted[1]?.text ?? "")).toBe(0);
	});

	it("drops an elastic segment that cannot shrink below minWidth", () => {
		const bounded = row(
			[
				segment({ id: "left", text: "alpha", priority: 10 }),
				segment({
					id: "right",
					text: "bravo-charlie",
					side: "right",
					priority: 0,
					elastic: true,
					minWidth: 8,
					shrink: "tail",
				}),
			],
			{ minGap: 1 },
		);
		expect(stripAnsi(renderOne(bounded, 10))).toBe("alpha");
	});

	it("closes ANSI styling when eliding the head of a styled segment", () => {
		const styled = "\x1b[31m/very/long/path/to/project\x1b[39m";
		const fitted = fitStatusRow(
			row(
				[
					segment({
						id: "path",
						text: styled,
						priority: 0,
						elastic: true,
						shrink: "head",
					}),
					segment({ id: "right", text: "OK", side: "right", priority: 1 }),
				],
				{ minGap: 1 },
			),
			20,
		);
		expect(fitted[0]?.text.endsWith("\x1b[0m")).toBe(true);
	});

	it("elides the head of a path-shaped segment", () => {
		const headShrunk = row(
			[
				segment({
					id: "path",
					text: "/very/long/path/to/project",
					priority: 0,
					elastic: true,
					shrink: "head",
				}),
				segment({ id: "filler", text: "tail", priority: 1 }),
			],
			{ minGap: 1 },
		);
		const line = stripAnsi(renderOne(headShrunk, 20));
		expect(line.startsWith("…to/project ")).toBe(true);
		expect(line.endsWith(" tail")).toBe(true);
	});
});

describe("status bar truncation", () => {
	it("truncates the last remaining segment with the Unicode marker", () => {
		const line = renderOne(row([segment({ id: "only", text: "abcdefghij" })]), 7);
		expect(stripAnsi(line)).toBe("abcdef…");
		expect(visibleWidth(line)).toBe(7);
	});

	it("uses the ASCII token marker when the profile disables unicode", () => {
		const line = renderOne(row([segment({ id: "only", text: "abcdefghij" })]), 7, false);
		expect(stripAnsi(line)).toBe("abcd...");
		expect(visibleWidth(line)).toBe(7);
	});

	it("accepts a row-level marker override", () => {
		const line = renderOne(row([segment({ id: "only", text: "abcdefghij" })], { ellipsis: "~" }), 7);
		expect(stripAnsi(line)).toBe("abcdef~");
	});

	it("keeps the row within width for every target column count", () => {
		for (const width of [40, 60, 80, 93, 100, 120]) {
			const fitted = row([
				segment({ id: "status", text: "status" }),
				segment({ id: "model", text: "model", side: "right" }),
			]);
			const line = renderOne(fitted, width);
			expect(visibleWidth(line)).toBe(width);
			expect(stripAnsi(line)).toBe(`status${" ".repeat(width - 11)}model`);
		}
	});
});

describe("status bar wide and styled content", () => {
	it("measures CJK characters as two cells when truncating", () => {
		const line = renderOne(row([segment({ id: "cjk", text: "日本語テスト" })]), 8);
		expect(stripAnsi(line)).toBe("日本語…");
		expect(visibleWidth(line)).toBe(7);
	});

	it("measures ANSI-styled text by its visible width", () => {
		const styled = "\x1b[31mabcdefghij\x1b[39m";
		const line = renderOne(row([segment({ id: "styled", text: styled })]), 7);
		expect(stripAnsi(line)).toBe("abcdef…");
		expect(visibleWidth(line)).toBe(7);
	});
});

describe("status bar tones", () => {
	it("applies a row tone once to each side group", () => {
		const line = renderOne(
			row(
				[
					segment({ id: "left", text: "a", tone: "error" }),
					segment({ id: "right", text: "b", side: "right", tone: "success" }),
				],
				{ tone: "dim", minGap: 2 },
			),
			10,
		);
		expect(line).toBe(`${theme.fg("dim", "a")}${theme.fg("dim", "        b")}`);
	});

	it("applies per-segment tones when the row has no tone", () => {
		const line = renderOne(row([segment({ id: "left", text: "x", tone: "error" })]), 10);
		expect(line).toBe(theme.fg("error", "x"));
	});
});

describe("status bar fitting result", () => {
	it("returns surviving segments in their original order", () => {
		const fitted = fitStatusRow(
			row(
				[
					segment({ id: "a", text: "aaaa", priority: 2 }),
					segment({ id: "b", text: "bbbb", priority: 0 }),
					segment({ id: "c", text: "cccc", side: "right", priority: 1 }),
				],
				{ minGap: 1 },
			),
			9,
		);
		expect(fitted.map((entry) => entry.id)).toEqual(["a", "c"]);
	});
});
