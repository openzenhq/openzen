/**
 * Contract tests for the domain-free agent shell facts, host, and theme contracts.
 *
 * These tests use only Node built-ins; the assignment targets are type-checked by
 * the root TypeScript config and exercised structurally at runtime.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ShellFacts, TranscriptSnapshot } from "../../src/app/facts.ts";
import type { AgentShellHost, ShellOptions, ShellSlots } from "../../src/app/host.ts";
import type { ShellTheme } from "../../src/app/theme/contract.ts";
import { DEFAULT_SHELL_METRICS } from "../../src/app/theme/metrics.ts";
import { DEFAULT_SHELL_STRINGS } from "../../src/app/theme/strings.ts";
import type { Component } from "../../src/tui.ts";

function createComponent(): Component {
	return {
		render: () => [],
		invalidate: () => {},
	};
}

function createTheme(): ShellTheme {
	return {
		fg: (_role, text) => text,
		bg: (_role, text) => text,
		style: (text) => text,
		rgb: () => ({ r: 0, g: 0, b: 0 }),
		colorMode: "none",
		symbols: {
			separator: "|",
			gutter: " ",
			gaugeFull: "#",
			gaugeEmpty: "-",
			spinner: ["-", "\\", "|", "/"],
			queue: ">",
			moreAbove: "^",
			moreBelow: "v",
			approvalDot: ".",
			bullet: "*",
			ellipsis: "...",
			prompt: ">",
		},
		effects: {
			gradient: false,
			shimmer: false,
			gaugeGradient: false,
		},
	};
}

test("ShellFacts accepts a minimal status and composer", () => {
	const facts: ShellFacts = {
		status: { cwd: "~/p", model: "m" },
		composer: { mode: "normal" },
	};
	assert.equal(facts.status.cwd, "~/p");
});

test("DEFAULT_SHELL_STRINGS returns the generic defaults", () => {
	assert.equal(DEFAULT_SHELL_STRINGS.working, "Working…");
	assert.equal(DEFAULT_SHELL_STRINGS.placeholder, "Ask anything…");
	assert.equal(DEFAULT_SHELL_STRINGS.bashPlaceholder, "Run a bash command…");
	assert.equal(DEFAULT_SHELL_STRINGS.compacting, "Compacting context…");
	assert.equal(DEFAULT_SHELL_STRINGS.retry(2, 5, 3), "Retrying (2/5) in 3s");
	assert.equal(DEFAULT_SHELL_STRINGS.queued(1), "1 message queued");
	assert.equal(DEFAULT_SHELL_STRINGS.queued(2), "2 messages queued");
	assert.equal(DEFAULT_SHELL_STRINGS.moreAbove(3), "3 more");
	assert.equal(DEFAULT_SHELL_STRINGS.moreBelow(3), "3 more");
});

test("DEFAULT_SHELL_METRICS exposes the generic metrics", () => {
	assert.equal(DEFAULT_SHELL_METRICS.gaugeCells, 5);
	assert.equal(DEFAULT_SHELL_METRICS.gaugeCellsWide, 8);
	assert.equal(DEFAULT_SHELL_METRICS.hangingIndent, 3);
	assert.equal(DEFAULT_SHELL_METRICS.contextWarningPercent, 70);
	assert.equal(DEFAULT_SHELL_METRICS.contextErrorPercent, 90);
	assert.equal(DEFAULT_SHELL_METRICS.composerMaxHeightRatio, 0.3);
	assert.equal(DEFAULT_SHELL_METRICS.spinnerIntervalMs, 80);
});

test("a ShellTheme implementation satisfies the contract", () => {
	const theme: ShellTheme = createTheme();
	assert.equal(theme.colorMode, "none");
	assert.equal(theme.symbols.separator, "|");
	assert.equal(theme.fg("accent", "x"), "x");
});

test("ShellOptions, ShellSlots, and AgentShellHost accept minimal values", () => {
	const theme = createTheme();
	const component = createComponent();
	const transcript: TranscriptSnapshot = {
		items: [{ key: "notice-1", index: 0, kind: "notice", component }],
		total: 1,
		hydrated: { from: 0, to: 1 },
	};
	const facts: ShellFacts = {
		status: { cwd: "~/p", model: "m" },
		composer: { mode: "normal" },
	};

	const options: ShellOptions = {
		mode: "regular",
		theme,
		strings: DEFAULT_SHELL_STRINGS,
		metrics: DEFAULT_SHELL_METRICS,
	};
	const slots: ShellSlots = { header: component };
	const host: AgentShellHost = {
		facts: () => facts,
		transcript: () => transcript,
		actions: {
			submit: () => {},
			followUp: () => {},
			interrupt: () => {},
			dequeue: () => {},
		},
	};

	assert.equal(options.mode, "regular");
	assert.equal(slots.header, component);
	assert.equal(host.facts().status.cwd, "~/p");
	assert.equal(host.transcript().total, 1);
});

test("TranscriptSnapshot keeps total and hydrated independent of items.length", () => {
	const component = createComponent();
	const snapshot: TranscriptSnapshot = {
		items: [{ key: "notice-1", index: 0, kind: "notice", component }],
		total: 60,
		hydrated: { from: 0, to: 1 },
	};

	assert.equal(snapshot.items.length, 1);
	assert.equal(snapshot.total, 60);
	assert.notEqual(snapshot.total, snapshot.items.length);
	assert.deepEqual(snapshot.hydrated, { from: 0, to: 1 });
});
