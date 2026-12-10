import assert from "node:assert/strict";
import { test } from "node:test";
import type { StatusSeg } from "../../src/app/facts.ts";
import { fitStatusSegs } from "../../src/app/status/fit.ts";
import { stripTerminalSequences, visibleWidth } from "../../src/utils.ts";

/** Separator budget the fitter reserves between adjacent segments. */
const GAP = 3;

function seg(overrides: Partial<StatusSeg> & Pick<StatusSeg, "id" | "text">): StatusSeg {
	return { side: "left", priority: 0, order: 0, ...overrides };
}

function ids(segments: readonly StatusSeg[]): string[] {
	return segments.map((segment) => segment.id);
}

/** Joined width the fitted row is allowed to occupy: texts plus one gap budget between them. */
function fittedWidth(segments: readonly StatusSeg[]): number {
	let width = 0;
	let count = 0;
	for (const segment of segments) {
		const segmentWidth = visibleWidth(segment.text);
		if (segmentWidth === 0) continue;
		width += segmentWidth;
		count++;
	}
	return count > 0 ? width + (count - 1) * GAP : 0;
}

test("drops provider, then gauge, then approval, then branch", () => {
	const segments = [
		seg({ id: "cwd", priority: 0, order: 0, text: "~/p", fixed: true }),
		seg({ id: "branch", priority: 4, order: 1, text: "main" }),
		seg({ id: "approval", priority: 3, order: 2, text: "always-ask" }),
		seg({ id: "gauge", priority: 2, order: 3, text: "62%" }),
		seg({ id: "provider", side: "right", priority: 1, order: 4, text: "(p)" }),
		seg({ id: "model", side: "right", priority: 0, order: 5, text: "m", fixed: true }),
	];
	const order: string[] = [];
	let previous = ids(fitStatusSegs(segments, 120));
	for (let width = 119; width >= 8; width--) {
		const current = ids(fitStatusSegs(segments, width));
		order.push(...previous.filter((id) => !current.includes(id)));
		previous = current;
	}
	assert.deepEqual(order.slice(0, 4), ["provider", "gauge", "approval", "branch"]);
});

test("middle tie-break: the left segment nearest the middle yields first", () => {
	const segments = [
		seg({ id: "outer", priority: 1, order: 0, text: "aaa" }),
		seg({ id: "middle", priority: 1, order: 1, text: "bbb" }),
		seg({ id: "inner", priority: 1, order: 2, text: "ccc" }),
	];
	assert.deepEqual(ids(fitStatusSegs(segments, 14)), ["outer", "middle"]);
	assert.deepEqual(ids(fitStatusSegs(segments, 8)), ["outer"]);
});

test("middle tie-break: the right segment nearest the middle yields first", () => {
	const segments = [
		seg({ id: "inner", side: "right", priority: 1, order: 0, text: "aaa" }),
		seg({ id: "middle", side: "right", priority: 1, order: 1, text: "bbb" }),
		seg({ id: "outer", side: "right", priority: 1, order: 2, text: "ccc" }),
	];
	assert.deepEqual(ids(fitStatusSegs(segments, 14)), ["middle", "outer"]);
	assert.deepEqual(ids(fitStatusSegs(segments, 8)), ["outer"]);
});

test("a priority tie yields the right side first", () => {
	const segments = [
		seg({ id: "left", priority: 2, order: 0, text: "left" }),
		seg({ id: "right", side: "right", priority: 2, order: 1, text: "right" }),
	];
	assert.deepEqual(ids(fitStatusSegs(segments, 10)), ["left"]);
});

test("elastic segments shrink to minWidth before being dropped", () => {
	const segments = [
		seg({ id: "left", priority: 10, order: 0, text: "alpha" }),
		seg({
			id: "right",
			side: "right",
			priority: 0,
			order: 1,
			text: "bravo-charlie",
			elastic: true,
			minWidth: 4,
			shrink: "tail",
		}),
	];
	const fitted = fitStatusSegs(segments, 12);
	assert.deepEqual(ids(fitted), ["left", "right"]);
	assert.equal(visibleWidth(fitted[1].text), 4);
	assert.ok(visibleWidth(fitted[1].text) < visibleWidth("bravo-charlie"));
});

test("drops an elastic segment that cannot shrink below minWidth", () => {
	const segments = [
		seg({ id: "left", priority: 10, order: 0, text: "alpha" }),
		seg({
			id: "right",
			side: "right",
			priority: 0,
			order: 1,
			text: "bravo-charlie",
			elastic: true,
			minWidth: 8,
			shrink: "tail",
		}),
	];
	assert.deepEqual(ids(fitStatusSegs(segments, 10)), ["left"]);
});

test("fixed segments never drop while a droppable segment remains", () => {
	const segments = [
		seg({
			id: "path",
			priority: 0,
			order: 0,
			text: "/very/long/path/to/project",
			fixed: true,
			minWidth: 8,
			shrink: "head",
		}),
		seg({ id: "branch", priority: 1, order: 1, text: "main" }),
	];
	const fitted = fitStatusSegs(segments, 15);
	assert.deepEqual(ids(fitted), ["path"]);
	const pathWidth = visibleWidth(fitted[0].text);
	assert.ok(pathWidth >= 8);
	assert.ok(pathWidth <= 15);

	const tiny = fitStatusSegs(segments, 0);
	assert.deepEqual(ids(tiny), ["path"]);
	assert.equal(visibleWidth(tiny[0].text), 0);
});

test("uses shortText before dropping a segment", () => {
	const segments = [
		seg({ id: "long", priority: 0, order: 0, text: "abcdefghij", shortText: "abc" }),
		seg({ id: "filler", priority: 1, order: 1, text: "xxxxx" }),
	];
	const fitted = fitStatusSegs(segments, 11);
	assert.deepEqual(ids(fitted), ["long", "filler"]);
	assert.equal(stripTerminalSequences(fitted[0].text), "abc");

	assert.deepEqual(ids(fitStatusSegs(segments, 10)), ["filler"]);
});

test("truncates the last non-fixed segment with the default marker", () => {
	const fitted = fitStatusSegs([seg({ id: "only", text: "abcdefghij" })], 7);
	assert.equal(stripTerminalSequences(fitted[0].text), "abcdef…");
	assert.equal(visibleWidth(fitted[0].text), 7);
});

test("an explicit empty ellipsis truncates without a marker", () => {
	const fitted = fitStatusSegs([seg({ id: "only", text: "abcdefghij", ellipsis: "" })], 7);
	assert.equal(stripTerminalSequences(fitted[0].text), "abcdefg");
	assert.equal(visibleWidth(fitted[0].text), 7);
});

test("measures CJK characters as two cells when truncating", () => {
	const fitted = fitStatusSegs([seg({ id: "cjk", text: "日本語テスト" })], 8);
	assert.equal(stripTerminalSequences(fitted[0].text), "日本語…");
	assert.equal(visibleWidth(fitted[0].text), 7);
});

test("measures ANSI-styled text by its visible width", () => {
	const styled = "\x1b[31mabcdefghij\x1b[39m";
	const fitted = fitStatusSegs([seg({ id: "styled", text: styled })], 7);
	assert.equal(stripTerminalSequences(fitted[0].text), "abcdef…");
	assert.equal(visibleWidth(fitted[0].text), 7);
});

test("keeps reset bytes when a shrink target fits only zero cells", () => {
	const fitted = fitStatusSegs(
		[
			seg({ id: "left", priority: 10, order: 0, text: "aaaaa" }),
			seg({
				id: "right",
				side: "right",
				priority: 0,
				order: 1,
				text: "模模",
				elastic: true,
				minWidth: 0,
				shrink: "tail",
				ellipsis: "",
			}),
		],
		9,
	);
	assert.equal(fitted.length, 2);
	assert.equal(fitted[1].text, "\x1b[0m");
	assert.equal(visibleWidth(fitted[1].text), 0);
});

test("elides the head of a path-shaped elastic segment", () => {
	const fitted = fitStatusSegs(
		[
			seg({ id: "path", priority: 0, order: 0, text: "/very/long/path/to/project", elastic: true, shrink: "head" }),
			seg({ id: "filler", priority: 1, order: 1, text: "tail" }),
		],
		20,
	);
	assert.deepEqual(ids(fitted), ["path", "filler"]);
	assert.equal(stripTerminalSequences(fitted[0].text), "…to/project");
});

test("closes ANSI styling when eliding the head", () => {
	const styled = "\x1b[31m/very/long/path/to/project\x1b[39m";
	const fitted = fitStatusSegs(
		[
			seg({ id: "path", priority: 0, order: 0, text: styled, elastic: true, shrink: "head" }),
			seg({ id: "right", side: "right", priority: 1, order: 1, text: "OK" }),
		],
		20,
	);
	assert.ok(fitted[0].text.endsWith("\x1b[0m"));
	assert.ok(visibleWidth(fitted[0].text) <= 20);
});

test("keeps the joined width within the target for representative segment sets", () => {
	const sets: readonly StatusSeg[][] = [
		[
			seg({
				id: "cwd",
				priority: 0,
				order: 0,
				text: "~/projects/openzen",
				fixed: true,
				minWidth: 8,
				shrink: "head",
			}),
			seg({ id: "branch", priority: 4, order: 1, text: "main*↑2" }),
			seg({ id: "approval", priority: 3, order: 2, text: "● always-ask" }),
			seg({ id: "gauge", priority: 2, order: 3, text: "███░░ 62%" }),
			seg({ id: "provider", side: "right", priority: 1, order: 4, text: "(deepseek)" }),
			seg({
				id: "model",
				side: "right",
				priority: 0,
				order: 5,
				text: "deepseek-v4-pro",
				fixed: true,
				shrink: "tail",
			}),
			seg({ id: "thinking", side: "right", priority: 6, order: 6, text: "high" }),
		],
		[
			seg({
				id: "cwd",
				priority: 0,
				order: 0,
				text: "~/projects/openzen",
				fixed: true,
				minWidth: 8,
				shrink: "head",
			}),
			seg({ id: "branch", priority: 4, order: 1, text: "main*↑2" }),
			seg({
				id: "model",
				side: "right",
				priority: 0,
				order: 2,
				text: "deepseek-v4-pro",
				fixed: true,
				shrink: "tail",
			}),
		],
		[seg({ id: "only", text: "abcdefghij" })],
	];

	for (const segments of sets) {
		for (const width of [0, 8, 50, 80, 120]) {
			const fitted = fitStatusSegs(segments, width);
			assert.ok(
				fittedWidth(fitted) <= width,
				`joined width ${fittedWidth(fitted)} exceeded ${width} for ${ids(segments).join(",")}`,
			);
		}
	}
});

test("does not mutate the input segments", () => {
	const segments = [
		seg({ id: "long", priority: 0, order: 0, text: "abcdefghij", shortText: "abc" }),
		seg({ id: "filler", priority: 1, order: 1, text: "xxxxx" }),
	];
	const snapshot = segments.map((segment) => ({ ...segment }));
	const fitted = fitStatusSegs(segments, 11);
	assert.deepEqual(ids(fitted), ["long", "filler"]);
	assert.deepEqual(segments, snapshot);
	assert.notEqual(fitted[0], segments[0]);
	assert.equal(segments[0].text, "abcdefghij");
});
