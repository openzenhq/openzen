/**
 * Status band segment, gauge, rendering, and click-region tests.
 *
 * These use Node built-ins only. The fake theme keeps `fg` as identity so rows are plain text;
 * unicode symbols exercise the ambiguous-width glyphs (`●`, `↑`, `█`) from the UX spec.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { StatusFacts } from "../../src/app/facts.ts";
import type { ShellActions } from "../../src/app/host.ts";
import { renderStatusBand, StatusBand } from "../../src/app/status/band.ts";
import { gauge } from "../../src/app/status/gauge.ts";
import { statusSegs } from "../../src/app/status/segments.ts";
import type { ShellColor, ShellTheme } from "../../src/app/theme/contract.ts";
import { DEFAULT_SHELL_METRICS } from "../../src/app/theme/metrics.ts";
import type { TuiMouseEvent } from "../../src/tui.ts";
import { visibleWidth } from "../../src/utils.ts";

const metrics = DEFAULT_SHELL_METRICS;

function symbols(overrides: Partial<ShellTheme["symbols"]> = {}): ShellTheme["symbols"] {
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
		...overrides,
	};
}

function createTheme(overrides: Partial<ShellTheme["symbols"]> = {}): ShellTheme {
	return {
		fg: (_role, text) => text,
		bg: (_role, text) => text,
		style: (text) => text,
		rgb: () => ({ r: 0, g: 0, b: 0 }),
		colorMode: "none",
		symbols: symbols(overrides),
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

const facts: StatusFacts = {
	cwd: "~/projects/openzen",
	branch: { name: "main", dirty: true, ahead: 2 },
	approval: { label: "always-ask", tone: "accent" },
	context: { percent: 62, window: 200000 },
	model: "deepseek-v4-pro",
	thinking: "high",
	thinkingSupported: true,
};

const factsWithProvider: StatusFacts = { ...facts, provider: "deepseek", providerCount: 2 };

function mouse(x: number, width = 80, y = 0): TuiMouseEvent {
	return {
		type: "click",
		button: "left",
		x,
		y,
		screenX: x,
		screenY: y,
		width,
		height: 1,
		shift: false,
		alt: false,
		ctrl: false,
	};
}

function actions(calls: string[]): ShellActions {
	return {
		submit: () => {},
		followUp: () => {},
		interrupt: () => {},
		dequeue: () => {},
		openModelPicker: () => {
			calls.push("model");
		},
		cycleApproval: () => {
			calls.push("approval");
		},
		openContextDetails: () => {
			calls.push("gauge");
		},
		openBranch: () => {
			calls.push("branch");
		},
	};
}

test("80 columns keeps status segments in order", () => {
	const ids = statusSegs(facts, theme, metrics, 80).map((segment) => segment.id);
	assert.deepEqual(ids, ["cwd", "branch", "approval", "gauge", "model", "thinking"]);

	const row = renderStatusBand(facts, theme, metrics, 80);
	const order = ["~/projects/openzen", "main*↑2", "● always-ask", "███░░ 62%", "deepseek-v4-pro", "high"];
	let previous = -1;
	for (const text of order) {
		const position = row.indexOf(text);
		assert.ok(position > previous, `${text} should follow the previous segment`);
		previous = position;
	}
	assert.ok(visibleWidth(row) <= 80);
});

test("review golden: 80 columns fits", () => {
	const row = renderStatusBand(facts, theme, metrics, 80);
	assert.equal(row, "~/projects/openzen  main*↑2 │ ● always-ask │ ███░░ 62% │ deepseek-v4-pro · high");
	assert.ok(visibleWidth(row) <= 80);
});

test("50 columns keeps cwd, branch, and model and drops the rest", () => {
	const row = renderStatusBand(factsWithProvider, theme, metrics, 50);
	assert.ok(row.includes("~/projects/openzen"));
	assert.ok(row.includes("main*↑2"));
	assert.ok(row.includes("deepseek-v4-pro"));
	assert.equal(row.includes("always-ask"), false);
	assert.equal(row.includes("62%"), false);
	assert.equal(row.includes("(deepseek)"), false);
	assert.equal(row.includes("high"), false);
	assert.ok(visibleWidth(row) <= 50);
});

test("120 columns uses the wide gauge", () => {
	const row = renderStatusBand(facts, theme, metrics, 120);
	assert.ok(row.includes("█████░░░ 62%"));
	assert.ok(visibleWidth(row) <= 120);
});

test("gauge clamps, rounds, and treats null as unknown", () => {
	assert.deepEqual(gauge(null, 5, metrics, theme), { text: "?", tone: "dim" });
	assert.equal(gauge(0, 5, metrics, theme).text, "░░░░░ 0%");
	assert.equal(gauge(100, 5, metrics, theme).text, "█████ 100%");
	assert.equal(gauge(150, 5, metrics, theme).text, "█████ 100%");
	assert.equal(gauge(62, 5, metrics, theme).text, "███░░ 62%");
	assert.equal(gauge(62, 8, metrics, theme).text, "█████░░░ 62%");
	// Cells are clamped to at least one.
	assert.equal(gauge(50, 0, metrics, theme).text, "█ 50%");
});

test("provider visibility follows count and explicit override", () => {
	const shown = renderStatusBand(factsWithProvider, theme, metrics, 120);
	assert.ok(shown.includes("(deepseek)"));

	const hidden = renderStatusBand({ ...factsWithProvider, showProvider: false }, theme, metrics, 120);
	assert.equal(hidden.includes("(deepseek)"), false);

	const forced = renderStatusBand(
		{ ...facts, provider: "deepseek", providerCount: 1, showProvider: true },
		theme,
		metrics,
		120,
	);
	assert.ok(forced.includes("(deepseek)"));

	const single = renderStatusBand({ ...facts, provider: "deepseek", providerCount: 1 }, theme, metrics, 120);
	assert.equal(single.includes("(deepseek)"), false);
});

test("thinking is omitted when unsupported or off", () => {
	const unsupported = renderStatusBand({ ...facts, thinkingSupported: false }, theme, metrics, 80);
	assert.equal(unsupported.includes("high"), false);

	const off = renderStatusBand({ ...facts, thinking: "off" }, theme, metrics, 80);
	assert.equal(off.includes("high"), false);
	assert.equal(off.includes("off"), false);
});

test("an unknown context percent renders ? instead of zero", () => {
	const row = renderStatusBand({ ...facts, context: { percent: null, window: 200000 } }, theme, metrics, 80);
	assert.ok(row.includes("?"));
	assert.equal(row.includes("0%"), false);
});

test("rendering applies semantic tone roles", () => {
	const gaugeRoles = (percent: number): ShellColor[] => {
		const recording = recordingTheme();
		renderStatusBand({ cwd: "~/p", context: { percent, window: 1 }, model: "m" }, recording.theme, metrics, 80);
		return recording.roles;
	};
	assert.ok(gaugeRoles(62).includes("accent"));
	assert.ok(gaugeRoles(70).includes("warning"));
	assert.ok(gaugeRoles(89).includes("warning"));
	assert.ok(gaugeRoles(90).includes("error"));
	assert.equal(gaugeRoles(62).includes("warning"), false);

	const approval = recordingTheme();
	renderStatusBand(
		{ cwd: "~/p", approval: { label: "yolo", tone: "warning" }, model: "m" },
		approval.theme,
		metrics,
		80,
	);
	assert.ok(approval.roles.includes("warning"));

	const branch = recordingTheme();
	renderStatusBand({ cwd: "~/p", branch: { name: "main" }, model: "m" }, branch.theme, metrics, 80);
	assert.ok(branch.roles.includes("accent"));
});

test("ASCII symbols replace every unicode glyph", () => {
	const ascii = createTheme({
		separator: "|",
		bullet: "*",
		gaugeFull: "#",
		gaugeEmpty: "-",
		approvalDot: "*",
		moreAbove: "^",
		moreBelow: "v",
		ellipsis: "...",
	});
	const row = renderStatusBand(facts, ascii, metrics, 80);
	for (const glyph of ["█", "░", "●", "│", "·", "↑", "↓", "…"]) {
		assert.equal(row.includes(glyph), false, `ASCII row must not contain ${glyph}`);
	}
	assert.ok(row.includes(" | "));
	assert.ok(row.includes(" * "));
	assert.ok(row.includes("main*^2"));
});

test("extra segments merge and fit at 50 and 80 columns", () => {
	const withExtras: StatusFacts = {
		...facts,
		extraSegments: [
			{ id: "host-left", side: "left", priority: 5, order: 9, text: "[L]" },
			{ id: "host-right", side: "right", priority: 6, order: 9, text: "[R]" },
		],
	};

	const segments = statusSegs(withExtras, theme, metrics, 80);
	const left = segments.find((segment) => segment.id === "host-left");
	const right = segments.find((segment) => segment.id === "host-right");
	assert.equal(left?.ellipsis, "…");
	assert.equal(right?.ellipsis, "…");

	for (const width of [50, 80]) {
		const row = renderStatusBand(withExtras, theme, metrics, width);
		assert.ok(row.includes("[L]"), `${width}: left extra should render`);
		assert.ok(row.includes("[R]"), `${width}: right extra should render`);
		assert.ok(visibleWidth(row) <= width);
	}
});

test("row width never exceeds 50, 80, or 120 columns", () => {
	for (const width of [50, 80, 120]) {
		const row = renderStatusBand(facts, theme, metrics, width);
		assert.ok(visibleWidth(row) <= width, `${width} columns rendered ${visibleWidth(row)} cells`);
	}
});

test("StatusBand routes clicks to the matching action once each", () => {
	const calls: string[] = [];
	const band = new StatusBand(facts, theme, metrics, actions(calls));
	const row = band.render(80)[0];

	const targets: readonly (readonly [string, string])[] = [
		["deepseek-v4-pro", "model"],
		["● always-ask", "approval"],
		["███░░ 62%", "gauge"],
		["main*↑2", "branch"],
	];
	for (const [text, id] of targets) {
		const x = row.indexOf(text);
		assert.ok(x >= 0, `${text} should be visible`);
		assert.deepEqual(band.handleMouse(mouse(x)), { handled: true });
		assert.equal(calls[calls.length - 1], id);
	}
	assert.deepEqual(calls, ["model", "approval", "gauge", "branch"]);
});

test("StatusBand ignores clicks without actions", () => {
	const band = new StatusBand(facts, theme, metrics);
	const row = band.render(80)[0];
	assert.equal(band.handleMouse(mouse(row.indexOf("deepseek-v4-pro"))), undefined);
});

test("StatusBand drops click regions for segments removed by fitting", () => {
	const calls: string[] = [];
	const band = new StatusBand(factsWithProvider, theme, metrics, actions(calls));
	const row = band.render(50)[0];

	assert.equal(row.includes("always-ask"), false);
	assert.equal(row.includes("62%"), false);
	for (let x = 0; x < 50; x++) {
		band.handleMouse(mouse(x, 50));
	}
	assert.equal(calls.includes("approval"), false);
	assert.equal(calls.includes("gauge"), false);

	const branchX = row.indexOf("main*↑2");
	assert.ok(branchX >= 0);
	calls.length = 0;
	assert.deepEqual(band.handleMouse(mouse(branchX, 50)), { handled: true });
	assert.deepEqual(calls, ["branch"]);
});

test("click regions stop at the trimmed row end", () => {
	const calls: string[] = [];
	const trailing = { ...facts, model: "deepseek   ", thinkingSupported: false };
	const band = new StatusBand(trailing, theme, metrics, actions(calls));
	const row = band.render(80)[0]!;
	const end = row.indexOf("deepseek") + "deepseek".length;

	assert.equal(end, row.length);
	assert.equal(band.handleMouse(mouse(end)), undefined);
	assert.deepEqual(band.handleMouse(mouse(end - 1)), { handled: true });
	assert.deepEqual(calls, ["model"]);
});

test("StatusBand ignores clicks outside the first row", () => {
	const calls: string[] = [];
	const band = new StatusBand(facts, theme, metrics, actions(calls));
	const row = band.render(80)[0];
	const x = row.indexOf("deepseek-v4-pro");
	assert.equal(band.handleMouse(mouse(x, 80, 1)), undefined);
	assert.deepEqual(calls, []);
});
