/**
 * Activity lane tests.
 *
 * These use Node built-ins only. The fake theme keeps `fg`/`bg`/`style` as identity so rows are
 * plain text; unicode symbols exercise the spinner and queue glyphs. Actions are not involved: the
 * lane is a pure string renderer.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { renderActivityLane } from "../../src/app/activity/lane.ts";
import type { ActivityFacts } from "../../src/app/facts.ts";
import type { ShellColor, ShellTheme } from "../../src/app/theme/contract.ts";
import type { ShellStrings } from "../../src/app/theme/strings.ts";
import { DEFAULT_SHELL_STRINGS } from "../../src/app/theme/strings.ts";
import { visibleWidth } from "../../src/utils.ts";

function createTheme(overrides: Partial<ShellTheme["symbols"]> = {}): ShellTheme {
	return {
		fg: (_role, text) => text,
		bg: (_role, text) => text,
		style: (text) => text,
		rgb: () => ({ r: 0, g: 0, b: 0 }),
		colorMode: "none",
		symbols: {
			separator: "│",
			gutter: " ",
			gaugeFull: "█",
			gaugeEmpty: "░",
			spinner: ["⠋", "⠙"],
			queue: "⏎",
			moreAbove: "↑",
			moreBelow: "↓",
			approvalDot: "●",
			bullet: "·",
			ellipsis: "…",
			prompt: ">",
			...overrides,
		},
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

const theme = createTheme();

test("working shows spinner, elapsed, speed, tokens, and the interrupt hint", () => {
	const rows = renderActivityLane(
		{ kind: "working", startedAt: 0, speed: 42, tokens: 1400, interruptHint: "esc to interrupt" },
		theme,
		80,
		0,
		12_000,
	);
	assert.equal(rows.length, 1);
	assert.match(rows[0]!, /^⠋ Working… 12s · 1\.4k tok · 42 tok\/s/);
	assert.match(rows[0]!, /esc to interrupt$/);
	assert.equal(visibleWidth(rows[0]!), 80);
});

test("spinner frame wraps around the symbol list", () => {
	assert.ok(renderActivityLane({ kind: "working" }, theme, 40, 1, 0)[0]!.startsWith("⠙ "));
	assert.ok(renderActivityLane({ kind: "working" }, theme, 40, 2, 0)[0]!.startsWith("⠋ "));
	assert.ok(renderActivityLane({ kind: "working" }, theme, 40, -1, 0)[0]!.startsWith("⠙ "));
});

test("an empty spinner list is omitted without a leading space", () => {
	const noSpinner = createTheme({ spinner: [] });
	assert.equal(renderActivityLane({ kind: "working" }, noSpinner, 40, 0, 0)[0], "Working…");
});

test("elapsed is omitted without startedAt and clamped at zero", () => {
	assert.equal(renderActivityLane({ kind: "working", tokens: 10 }, theme, 80, 0, 5_000)[0], "⠋ Working… 10 tok");
	assert.equal(renderActivityLane({ kind: "working", startedAt: 10_000 }, theme, 80, 0, 5_000)[0], "⠋ Working… 0s");
});

test("tokens drop before elapsed, and elapsed before speed", () => {
	const facts: ActivityFacts = { kind: "working", startedAt: 0, tokens: 1400, speed: 42 };

	const roomy = renderActivityLane(facts, theme, 30, 0, 12_000)[0]!;
	assert.equal(roomy, "⠋ Working… 12s · 42 tok/s");

	const tighter = renderActivityLane(facts, theme, 22, 0, 12_000)[0]!;
	assert.equal(tighter, "⠋ Working… 42 tok/s");

	const tightest = renderActivityLane(facts, theme, 18, 0, 12_000)[0]!;
	assert.equal(tightest, "⠋ Working…");
});

test("compaction shows spinner and label with no metrics", () => {
	const rows = renderActivityLane(
		{ kind: "compacting", startedAt: 0, tokens: 1400, speed: 42, interruptHint: "esc to cancel" },
		theme,
		80,
		0,
		5_000,
	);
	assert.equal(rows.length, 1);
	assert.match(rows[0]!, /^⠋ Compacting context…/);
	assert.match(rows[0]!, /esc to cancel$/);
	assert.equal(rows[0]!.includes("tok"), false);
	assert.equal(rows[0]!.includes("5s"), false);
});

test("retry shows the retry text, reason, hint, and a queue row", () => {
	const rows = renderActivityLane(
		{
			kind: "retrying",
			retry: { attempt: 2, max: 5, delayMs: 2_500, reason: "rate limited" },
			interruptHint: "esc to cancel",
			queued: 1,
		},
		theme,
		80,
		1,
		0,
	);
	assert.equal(rows.length, 2);
	assert.match(rows[0]!, /^⠙ Retrying \(2\/5\) in 3s · rate limited/);
	assert.match(rows[0]!, /esc to cancel$/);
	assert.equal(rows[1], "⏎ 1 message queued");
});

test("queue alone renders one row and sizes the plural", () => {
	assert.deepEqual(renderActivityLane({ kind: "idle", queued: 1 }, theme, 80, 0, 0), ["⏎ 1 message queued"]);
	assert.deepEqual(renderActivityLane({ kind: "idle", queued: 2 }, theme, 80, 0, 0), ["⏎ 2 messages queued"]);
});

test("queued zero is not a queue", () => {
	assert.deepEqual(renderActivityLane({ kind: "idle", queued: 0 }, theme, 80, 0, 0), []);
});

test("notices alone occupy a left-aligned secondary row", () => {
	const rows = renderActivityLane({ kind: "idle", notices: ["saved", "synced"] }, theme, 20, 0, 0);
	assert.deepEqual(rows, ["saved · synced"]);
});

test("idle with nothing renders no rows", () => {
	assert.deepEqual(renderActivityLane({ kind: "idle" }, theme, 80, 0, 0), []);
});

test("working plus queue plus notice keeps the notice on the primary row", () => {
	const rows = renderActivityLane(
		{ kind: "working", startedAt: 0, tokens: 1400, queued: 1, notices: ["ext ready"] },
		theme,
		80,
		0,
		12_000,
	);
	assert.equal(rows.length, 2);
	assert.ok(rows[0]!.includes("Working"));
	assert.ok(rows[0]!.includes("ext ready"));
	assert.equal(rows[1], "⏎ 1 message queued");
	assert.equal(visibleWidth(rows[0]!), 80);
});

test("notices drop before the queue when they cannot share a row", () => {
	const rows = renderActivityLane(
		{ kind: "idle", queued: 1, notices: ["this notice is much too long"] },
		theme,
		18,
		0,
		0,
	);
	assert.deepEqual(rows, ["⏎ 1 message queued"]);
});

test("the queue yields when it cannot fit, while a lone notice is truncated", () => {
	assert.deepEqual(renderActivityLane({ kind: "idle", queued: 1 }, theme, 10, 0, 0), []);

	const notice = renderActivityLane({ kind: "idle", notices: ["a long standalone notice"] }, theme, 10, 0, 0);
	assert.equal(notice.length, 1);
	assert.ok(visibleWidth(notice[0]!) <= 10);
});

test("idle queue and notice share one row when they fit", () => {
	const rows = renderActivityLane({ kind: "idle", queued: 1, notices: ["hi"] }, theme, 30, 0, 0);
	assert.equal(rows.length, 1);
	assert.ok(rows[0]!.startsWith("⏎ 1 message queued"));
	assert.ok(rows[0]!.endsWith("hi"));
	assert.equal(visibleWidth(rows[0]!), 30);
});

test("the hint falls back to its first token and then disappears", () => {
	const facts: ActivityFacts = { kind: "working", interruptHint: "esc to interrupt" };

	const shortened = renderActivityLane(facts, theme, 20, 0, 0)[0]!;
	assert.equal(visibleWidth(shortened), 20);
	assert.ok(shortened.endsWith("esc"));
	assert.equal(shortened.includes("to interrupt"), false);

	const omitted = renderActivityLane(facts, theme, 12, 0, 0)[0]!;
	assert.equal(omitted, "⠋ Working…");
	assert.equal(omitted, omitted.trimEnd());
});

test("the interrupt hint is data, not a hardcoded esc", () => {
	const rows = renderActivityLane({ kind: "working", interruptHint: "ctrl+c to stop" }, theme, 40, 0, 0);
	assert.match(rows[0]!, /ctrl\+c to stop$/);
	assert.equal(rows[0]!.includes("esc"), false);
});

test("custom strings and labels override the defaults", () => {
	const strings: ShellStrings = {
		...DEFAULT_SHELL_STRINGS,
		working: "Thinking",
		compacting: "Packing",
		retry: (attempt, max, seconds) => `Again ${attempt}/${max} in ${seconds}s`,
		queued: (count) => `${count} waiting`,
	};

	assert.equal(renderActivityLane({ kind: "working" }, theme, 40, 0, 0, strings)[0], "⠋ Thinking");
	assert.equal(renderActivityLane({ kind: "compacting" }, theme, 40, 0, 0, strings)[0], "⠋ Packing");
	assert.equal(
		renderActivityLane(
			{ kind: "retrying", retry: { attempt: 1, max: 3, delayMs: 1_000 } },
			theme,
			40,
			0,
			0,
			strings,
		)[0],
		"⠋ Again 1/3 in 1s",
	);
	assert.equal(renderActivityLane({ kind: "idle", queued: 2 }, theme, 40, 0, 0, strings)[0], "⏎ 2 waiting");
	assert.equal(
		renderActivityLane({ kind: "working", label: "Custom work" }, theme, 40, 0, 0, strings)[0],
		"⠋ Custom work",
	);
});

test("ASCII symbols replace every unicode glyph", () => {
	const ascii = createTheme({ spinner: ["|"], queue: ">" });
	const joined = renderActivityLane({ kind: "working", tokens: 1400, queued: 1 }, ascii, 80, 0, 0).join("\n");
	for (const glyph of ["⠋", "⠙", "⏎"]) {
		assert.equal(joined.includes(glyph), false, `ASCII lane must not contain ${glyph}`);
	}
	assert.ok(joined.includes("| Working…"));
	assert.ok(joined.includes("> 1 message queued"));
});

test("formatTokens covers each magnitude", () => {
	const text = (tokens: number): string =>
		renderActivityLane({ kind: "working", tokens }, theme, 80, 0, 0)[0]!.replace("⠋ Working…", "");
	assert.equal(text(999), " 999 tok");
	assert.equal(text(1400), " 1.4k tok");
	assert.equal(text(12_345), " 12k tok");
	assert.equal(text(1_400_000), " 1.4M tok");
	assert.equal(text(42_000_000), " 42M tok");
});

test("spinner is accent, label is text, and metrics/hints/notices are dim", () => {
	const recording = recordingTheme();
	renderActivityLane(
		{ kind: "working", startedAt: 0, tokens: 1400, speed: 42, interruptHint: "esc", notices: ["n"] },
		recording.theme,
		80,
		0,
		12_000,
	);
	assert.ok(recording.roles.includes("accent"));
	assert.ok(recording.roles.includes("text"));
	assert.ok(recording.roles.includes("dim"));
});

test("queue rows use text tone and notices use dim", () => {
	const queue = recordingTheme();
	renderActivityLane({ kind: "idle", queued: 1 }, queue.theme, 40, 0, 0);
	assert.deepEqual(queue.roles, ["text"]);

	const notice = recordingTheme();
	renderActivityLane({ kind: "idle", notices: ["n"] }, notice.theme, 40, 0, 0);
	assert.deepEqual(notice.roles, ["dim"]);

	const shared = recordingTheme();
	renderActivityLane({ kind: "idle", queued: 1, notices: ["n"] }, shared.theme, 40, 0, 0);
	assert.deepEqual(shared.roles, ["text", "dim"]);
});

test("idle with a queue and/or notices never renders more than one row", () => {
	const combos: ActivityFacts[] = [
		{ kind: "idle", queued: 3 },
		{ kind: "idle", notices: ["a"] },
		{ kind: "idle", queued: 3, notices: ["a"] },
	];
	for (const facts of combos) {
		const rows = renderActivityLane(facts, theme, 80, 0, 0);
		assert.ok(rows.length <= 1, `${facts.kind} rendered ${rows.length} rows`);
		assert.ok(rows.every((row) => visibleWidth(row) <= 80));
	}
});

test("rows never exceed the normalized width for any state", () => {
	const cases: ActivityFacts[] = [
		{
			kind: "working",
			startedAt: 0,
			tokens: 1_400_000,
			speed: 42,
			interruptHint: "esc to interrupt",
			queued: 2,
			notices: ["extension ready"],
		},
		{ kind: "compacting", interruptHint: "esc to cancel", notices: ["working"] },
		{
			kind: "retrying",
			retry: { attempt: 2, max: 5, delayMs: 2_500, reason: "rate limited" },
			interruptHint: "esc to cancel",
			queued: 1,
		},
		{ kind: "idle", queued: 1, notices: ["notice"] },
		{ kind: "idle", notices: ["a longer notice that will not fit"] },
	];

	for (const width of [0, 1, 5, 9, 10, 12, 20, 30, 50, 80, 120]) {
		for (const facts of cases) {
			const rows = renderActivityLane(facts, theme, width, 0, 0);
			assert.ok(rows.length <= 2, `${facts.kind}@${width} rendered ${rows.length} rows`);
			for (const row of rows) {
				assert.ok(
					visibleWidth(row) <= width,
					`${facts.kind}@${width} rendered ${JSON.stringify(row)} (${visibleWidth(row)} cells)`,
				);
			}
		}
	}

	assert.deepEqual(renderActivityLane({ kind: "working" }, theme, -5, 0, 0), []);
});
