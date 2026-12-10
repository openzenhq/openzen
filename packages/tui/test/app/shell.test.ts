/**
 * AgentShell composition tests.
 *
 * These use the real main-screen/alt-screen TUI implementations and a fake host. The theme keeps
 * `fg`/`bg`/`style` as identity so rows are plain text; only the symbols are unicode. Assertions are
 * structural and order-based, not golden frames.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActivityFacts, ShellFacts, TranscriptSnapshot, WelcomeFacts } from "../../src/app/facts.ts";
import type { AgentShellHost } from "../../src/app/host.ts";
import { createAgentShell } from "../../src/app/index.ts";
import type { ShellTheme } from "../../src/app/theme/contract.ts";
import { DEFAULT_SHELL_METRICS } from "../../src/app/theme/metrics.ts";
import { DEFAULT_SHELL_STRINGS } from "../../src/app/theme/strings.ts";
import { Editor } from "../../src/components/editor.ts";
import { type Component, CURSOR_MARKER, FAKE_CURSOR_END, FAKE_CURSOR_START, type TUI } from "../../src/tui.ts";
import { TuiAltScreen } from "../../src/tui-alt-screen.ts";
import { TuiMainScreen } from "../../src/tui-main-screen.ts";
import { VirtualTerminal } from "../virtual-terminal.ts";

const WELCOME: WelcomeFacts = {
	version: "0.0.1",
	name: "OpenZen",
	mark: [],
	wordmark: [],
	hints: "Type /help",
};

function symbols(): ShellTheme["symbols"] {
	return {
		separator: "│",
		gutter: "╰─ ",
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
	};
}

function unicodeTheme(): ShellTheme {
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

function row(text: string): Component {
	return {
		render: () => [text],
		invalidate: () => {},
	};
}

function stripSentinels(text: string): string {
	return text.replaceAll(FAKE_CURSOR_START, "").replaceAll(FAKE_CURSOR_END, "").replaceAll(CURSOR_MARKER, "");
}

interface Harness {
	tui: TUI;
	vt: VirtualTerminal;
	shell: ReturnType<typeof createAgentShell>;
	frameLines(width?: number): string[];
	frame(width?: number): string;
	setActivity(activity: ActivityFacts): void;
	factsCalls(): number;
	transcriptCalls(): number;
}

function createHarness(options: { fullscreen?: boolean; cols?: number; rows?: number } = {}): Harness {
	const cols = options.cols ?? 50;
	const rows = options.rows ?? 24;
	const vt = new VirtualTerminal(cols, rows);
	const tui: TUI = options.fullscreen ? new TuiAltScreen(vt) : new TuiMainScreen(vt);

	let facts: ShellFacts = {
		status: { cwd: "~/work", model: "gpt-test" },
		composer: { mode: "normal" },
		welcome: WELCOME,
	};
	const transcript: TranscriptSnapshot = { items: [], total: 0, hydrated: { from: 0, to: 0 } };
	let factsCalls = 0;
	let transcriptCalls = 0;
	const host: AgentShellHost = {
		facts: () => {
			factsCalls += 1;
			return facts;
		},
		transcript: () => {
			transcriptCalls += 1;
			return transcript;
		},
		actions: {
			submit: () => {},
			followUp: () => {},
			interrupt: () => {},
			dequeue: () => {},
		},
	};

	const shell = createAgentShell(tui, host, {
		theme: unicodeTheme(),
		strings: DEFAULT_SHELL_STRINGS,
		metrics: DEFAULT_SHELL_METRICS,
	});

	const frameLines = (width = cols): string[] => tui.render(width).map(stripSentinels);

	return {
		tui,
		vt,
		shell,
		frameLines,
		frame: (width = cols) => frameLines(width).join("\n"),
		setActivity: (activity) => {
			facts = { ...facts, activity };
			shell.invalidate("activity");
		},
		factsCalls: () => factsCalls,
		transcriptCalls: () => transcriptCalls,
	};
}

test("mount renders the composer band and status band and focuses the composer editor", () => {
	const harness = createHarness();
	harness.shell.mount();

	const frame = harness.frame();
	assert.ok(frame.includes("╰─ "), frame);
	assert.ok(frame.includes("~/work"), frame);
	assert.ok(frame.includes("gpt-test"), frame);
	assert.ok(harness.shell.focusTarget() instanceof Editor);

	harness.shell.dispose();
});

test("layout and mount/dispose are idempotent", () => {
	const harness = createHarness();

	assert.doesNotThrow(() => harness.shell.layout("regular"));
	assert.doesNotThrow(() => harness.shell.layout("fullscreen"));

	harness.shell.mount();
	harness.shell.mount();
	harness.shell.dispose();
	harness.shell.dispose();
});

test("fullscreen mounts through the viewport layout root", () => {
	const harness = createHarness({ fullscreen: true });
	harness.shell.mount();

	const frame = harness.frame();
	assert.ok(frame.includes("╰─ "), frame);
	assert.ok(frame.includes("~/work"), frame);
	assert.ok(frame.includes("gpt-test"), frame);
	assert.ok(harness.shell.focusTarget() instanceof Editor);

	harness.shell.dispose();
});

test("a custom header hides the built-in welcome", () => {
	const harness = createHarness();
	harness.shell.mount();
	assert.ok(harness.frame().includes("OpenZen"));

	harness.shell.setSlots({ header: row("HEADER") });
	const frame = harness.frame();
	assert.ok(frame.includes("HEADER"), frame);
	assert.ok(!frame.includes("OpenZen"), frame);

	harness.shell.dispose();
});

test("a custom footer hides the status band and follows the composer", () => {
	const harness = createHarness();
	harness.shell.mount();

	harness.shell.setSlots({ footer: row("CUSTOM-FOOTER") });
	const lines = harness.frameLines();
	const composer = lines.findIndex((line) => line.includes("╰─ "));
	const footer = lines.findIndex((line) => line.includes("CUSTOM-FOOTER"));
	assert.ok(composer >= 0, lines.join("\n"));
	assert.ok(footer > composer, lines.join("\n"));
	assert.ok(!lines.join("\n").includes("~/work"), lines.join("\n"));

	harness.shell.dispose();
});

test("a custom editor replaces the band composer and becomes the focus target", () => {
	const harness = createHarness();
	harness.shell.mount();
	const customEditor = row("CUSTOM-EDITOR");

	harness.shell.setSlots({ editor: customEditor });
	const lines = harness.frameLines();
	assert.ok(
		lines.some((line) => line.includes("CUSTOM-EDITOR")),
		lines.join("\n"),
	);
	assert.ok(!lines.join("\n").includes("╰─ "), lines.join("\n"));
	assert.strictEqual(harness.shell.focusTarget(), customEditor);

	harness.shell.dispose();
});

test("legacy footer renders only in legacy mode and falls back to the band when missing", () => {
	const harness = createHarness();
	harness.shell.mount();
	const legacy = row("LEGACY-FOOTER");
	const custom = row("CUSTOM-FOOTER");

	harness.shell.setOptions({ statusMode: "legacy-footer" });
	harness.shell.setSlots({ legacyFooter: legacy });
	let frame = harness.frame();
	assert.ok(frame.includes("LEGACY-FOOTER"), frame);
	assert.ok(!frame.includes("~/work"), frame);

	harness.shell.setSlots({ footer: custom });
	frame = harness.frame();
	assert.ok(frame.includes("CUSTOM-FOOTER"), frame);
	assert.ok(!frame.includes("LEGACY-FOOTER"), frame);

	harness.shell.dispose();

	const fallback = createHarness();
	fallback.shell.mount();
	fallback.shell.setOptions({ statusMode: "legacy-footer" });
	assert.ok(fallback.frame().includes("~/work"));
	fallback.shell.dispose();
});

test("setOptions updates the rendered theme, strings, metrics, and mode", () => {
	const harness = createHarness();
	harness.shell.mount();

	const updatedTheme: ShellTheme = {
		...unicodeTheme(),
		symbols: { ...symbols(), gutter: ">> ", separator: "SEP" },
	};
	harness.shell.setOptions({
		theme: updatedTheme,
		strings: { ...DEFAULT_SHELL_STRINGS, placeholder: "TYPE-HERE" },
		metrics: { ...DEFAULT_SHELL_METRICS, hangingIndent: 5 },
	});

	const frame = harness.frame();
	assert.ok(frame.includes(">> "), frame);
	assert.ok(frame.includes("TYPE-HERE"), frame);
	assert.ok(frame.includes("SEP"), frame);

	const editor = harness.shell.focusTarget();
	assert.ok(editor instanceof Editor);
	editor.setText("one\ntwo");
	const lines = harness.frameLines();
	const continuation = lines.find((line) => line.includes("two"));
	assert.ok(continuation !== undefined, lines.join("\n"));
	assert.ok(continuation!.startsWith("     "), JSON.stringify(continuation));

	assert.doesNotThrow(() => harness.shell.setOptions({ mode: "fullscreen" }));

	harness.shell.dispose();
});

test("invalidate(zone) only refreshes the requested zone", () => {
	const harness = createHarness();
	harness.shell.mount();

	const factsAfterMount = harness.factsCalls();
	const transcriptAfterMount = harness.transcriptCalls();

	harness.shell.invalidate("activity");
	assert.equal(harness.transcriptCalls(), transcriptAfterMount);
	assert.ok(harness.factsCalls() > factsAfterMount);

	const factsBeforeTranscript = harness.factsCalls();
	harness.shell.invalidate("transcript");
	assert.equal(harness.factsCalls(), factsBeforeTranscript);
	assert.equal(harness.transcriptCalls(), transcriptAfterMount + 1);

	harness.shell.dispose();
});

test("working activity adds a spinner row above the composer and idle removes it", () => {
	const harness = createHarness();
	harness.shell.mount();

	harness.setActivity({ kind: "working", label: "Thinking" });
	let lines = harness.frameLines();
	const spinner = lines.findIndex((line) => line.includes("⠋"));
	const composer = lines.findIndex((line) => line.includes("╰─ "));
	assert.ok(spinner >= 0, lines.join("\n"));
	assert.ok(composer >= 0, lines.join("\n"));
	assert.ok(spinner < composer, lines.join("\n"));

	harness.setActivity({ kind: "idle" });
	lines = harness.frameLines();
	assert.ok(!lines.join("\n").includes("⠋"), lines.join("\n"));

	harness.shell.dispose();
});

test("dispose detaches the shell without stopping the TUI", () => {
	const harness = createHarness();
	harness.shell.mount();
	harness.shell.dispose();

	assert.strictEqual(harness.tui.terminal, harness.vt);
	assert.doesNotThrow(() => harness.tui.render(50));

	const child = row("STILL-ALIVE");
	harness.tui.addChild(child);
	assert.ok(harness.frameLines().some((line) => line.includes("STILL-ALIVE")));
});
