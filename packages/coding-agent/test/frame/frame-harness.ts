/**
 * Frame baseline harness for the current interactive shell.
 *
 * The fixture uses the real components and the same composition as `InteractiveMode`: the header
 * is inside the scrolling document, the dock is fixed in fullscreen, and regular mode writes into
 * the terminal scrollback. Timers are absent: the working indicator has one static frame.
 *
 * Goldens are plain text. Updating them requires OPENZEN_UPDATE_FRAME_GOLDENS=1 and a reviewed diff;
 * CI never sets that variable.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AssistantMessage } from "@openzenhq/pi-ai";
import {
	Container,
	resetCapabilitiesCache,
	setCapabilityOverrides,
	stripTerminalSequences,
	Text,
	type TUI,
	TuiAltScreen,
	TuiMainScreen,
	visibleWidth,
} from "@openzenhq/pi-tui";
import { VirtualTerminal } from "../../../tui/test/virtual-terminal.ts";
import { APP_NAME, VERSION } from "../../src/config.ts";
import type { AgentSession } from "../../src/core/agent-session.ts";
import type { ReadonlyFooterDataProvider } from "../../src/core/footer-data-provider.ts";
import { KeybindingsManager } from "../../src/core/keybindings.ts";
import { createChatViewport } from "../../src/modes/interactive/chat-viewport.ts";
import { AssistantMessageComponent } from "../../src/modes/interactive/components/assistant-message.ts";
import { CustomEditor } from "../../src/modes/interactive/components/custom-editor.ts";
import { FooterComponent } from "../../src/modes/interactive/components/footer.ts";
import { WorkingStatusIndicator } from "../../src/modes/interactive/components/status-indicator.ts";
import { ToolExecutionComponent } from "../../src/modes/interactive/components/tool-execution.ts";
import { UserMessageComponent } from "../../src/modes/interactive/components/user-message.ts";
import { getEditorTheme, initTheme, theme } from "../../src/modes/interactive/theme/theme.ts";

export type FrameMode = "regular" | "fullscreen";
export type FrameVariant = "color" | "no-color";

export interface FrameSize {
	width: number;
	height: number;
}

export interface FrameOptions extends FrameSize {
	mode: FrameMode;
	variant: FrameVariant;
}

export interface FrameResult extends FrameOptions {
	viewport: string[];
	scrollback: string[];
	writes: string;
}

export const FRAME_MODES: readonly FrameMode[] = ["regular", "fullscreen"];
export const FRAME_SIZES: readonly FrameSize[] = [
	{ width: 80, height: 24 },
	{ width: 120, height: 40 },
];

export const FRAME_CWD = "/work/project";
export const FRAME_SESSION_NAME = "baseline";
export const COMPOSER_TEXT = "Add a regression test for the parser boundary.";
export const HEADER_MARKER = "ctrl+o tools";

const USAGE = { input: 12_480, output: 3_210, cacheRead: 8_100, cacheWrite: 0, cost: { total: 0.421 } };
const ENTRIES = [{ type: "message", message: { role: "assistant", usage: USAGE } }];

const PROFILE_ENV_KEYS = [
	"NO_COLOR",
	"OPENZEN_TRUE_COLOR",
	"OPENZEN_ASCII",
	"OPENZEN_HYPERLINKS",
	"OPENZEN_IMAGE_PROTOCOL",
	"TERM",
	"COLORTERM",
	"TMUX",
	"TERM_PROGRAM",
	"TERMINAL_EMULATOR",
	"WT_SESSION",
	"WSL_DISTRO_NAME",
	"WSL_INTEROP",
	"KITTY_WINDOW_ID",
	"GHOSTTY_RESOURCES_DIR",
	"WEZTERM_PANE",
	"ITERM_SESSION_ID",
	"ALACRITTY_WINDOW_ID",
	"ORCA_IMAGE_PROTOCOL",
	"WARP_SESSION_ID",
	"WARP_TERMINAL_SESSION_UUID",
] as const;

const GOLDEN_DIR = fileURLToPath(new URL("./__golden__/", import.meta.url));

class RecordingTerminal extends VirtualTerminal {
	readonly writes: string[] = [];

	override write(data: string): void {
		this.writes.push(data);
		super.write(data);
	}

	getWrites(): string {
		return this.writes.join("");
	}
}

function setFrameEnvironment(variant: FrameVariant): () => void {
	const saved: Record<string, string | undefined> = {};
	for (const key of PROFILE_ENV_KEYS) {
		saved[key] = process.env[key];
		delete process.env[key];
	}
	process.env.TERM = "xterm-256color";
	if (variant === "no-color") process.env.NO_COLOR = "1";
	else process.env.OPENZEN_TRUE_COLOR = "1";

	// Capability detection caches; every frame starts from the environment above.
	setCapabilityOverrides({});
	resetCapabilitiesCache();
	initTheme("dark", false);
	return () => {
		for (const key of PROFILE_ENV_KEYS) {
			if (saved[key] === undefined) delete process.env[key];
			else process.env[key] = saved[key];
		}
		setCapabilityOverrides({});
		resetCapabilitiesCache();
		initTheme("dark", false);
	};
}

function fakeSession(): AgentSession {
	return {
		state: {
			model: { id: "deepseek-v4", provider: "deepseek", contextWindow: 200_000, reasoning: true },
			thinkingLevel: "high",
		},
		sessionManager: {
			getEntries: () => ENTRIES,
			getEntryCount: () => ENTRIES.length,
			getSessionId: () => "frame-session",
			getLeafId: () => null,
			getSessionName: () => FRAME_SESSION_NAME,
			getCwd: () => FRAME_CWD,
		},
		getContextUsage: () => ({ contextWindow: 200_000, percent: 12.3 }),
		routedModel: undefined,
		modelRuntime: { isUsingSubscription: () => false },
	} as unknown as AgentSession;
}

function fakeFooterData(): ReadonlyFooterDataProvider {
	return {
		getGitBranch: () => "main",
		getExtensionStatuses: () => new Map<string, string>(),
		getAvailableProviderCount: () => 2,
		onBranchChange: () => () => {},
	} as unknown as ReadonlyFooterDataProvider;
}

function fakeAssistantMessage(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		stopReason: "stop",
		errorMessage: undefined,
	} as unknown as AssistantMessage;
}

function headerLine(): Text {
	return new Text(
		`${theme.bold(theme.fg("accent", APP_NAME))} ${theme.fg("muted", `· ${FRAME_CWD}`)}\n${theme.fg("dim", "ctrl+o tools · ctrl+l models · / commands · ! bash")}`,
		1,
		0,
	);
}

function makeDocument(ui: TUI): Container {
	const document = new Container();
	document.addChild(headerLine());
	document.addChild(new UserMessageComponent("Add a regression test for the parser boundary.", undefined, 1));
	document.addChild(
		new AssistantMessageComponent(
			fakeAssistantMessage(
				[
					"## Root cause",
					"",
					"The parser drops the last token when the input ends at a boundary. I found the failing case and kept the old behavior for complete input.",
					"",
					"- added a boundary test",
					"- patched the token loop",
				].join("\n"),
			),
			false,
			undefined,
			"Thinking...",
			1,
		),
	);

	const tool = new ToolExecutionComponent(
		"bash",
		"frame-tool",
		{ command: "npm test -- parser" },
		{},
		undefined,
		ui,
		FRAME_CWD,
	);
	tool.updateResult(
		{
			content: [{ type: "text", text: "PASS parser.test.ts\nTests: 42 passed\nTime: 1.2s" }],
			isError: false,
		},
		false,
	);
	tool.setExpanded(false);
	document.addChild(tool);
	return document;
}

function addToMainScreen(ui: TUI, components: readonly (Container | CustomEditor | FooterComponent)[]): void {
	for (const component of components) ui.addChild(component);
}

export async function renderShellFrame(options: FrameOptions): Promise<FrameResult> {
	const restore = setFrameEnvironment(options.variant);
	try {
		const terminal = new RecordingTerminal(options.width, options.height);
		const ui = options.mode === "fullscreen" ? new TuiAltScreen(terminal) : new TuiMainScreen(terminal);
		const document = makeDocument(ui);

		const editor = new CustomEditor(ui, getEditorTheme(), new KeybindingsManager(), {
			paddingX: 1,
			autocompleteMaxVisible: 5,
			embedWorkingStatus: true,
		});
		editor.setText(COMPOSER_TEXT);
		const working = new WorkingStatusIndicator(ui, "Working", { frames: ["*"] });
		editor.setWorkingStatusIndicator(working);

		const footer = new FooterComponent(fakeSession(), fakeFooterData());
		footer.setApprovalMode({ mode: "write", source: "global" });

		const editorContainer = new Container();
		editorContainer.addChild(editor);
		const footerContainer = new Container();
		footerContainer.addChild(footer);
		const pending = new Container();
		pending.addChild(new Text(theme.fg("dim", "Steering: keep the old behavior"), 1, 0));
		const status = new Container();
		const widgetsAbove = new Container();
		widgetsAbove.addChild(new Text(theme.fg("muted", "Todo · 2 open"), 1, 0));
		const widgetsBelow = new Container();

		if (options.mode === "fullscreen" && ui instanceof TuiAltScreen) {
			const viewport = createChatViewport({
				document,
				pendingMessages: pending,
				status,
				widgetsAbove,
				editor: editorContainer,
				widgetsBelow,
				footer: footerContainer,
				scrollbar: "auto",
			});
			ui.setLayoutRoot(viewport.root);
		} else {
			addToMainScreen(ui, [document, pending, status, widgetsAbove, editorContainer, widgetsBelow, footerContainer]);
		}

		ui.setFocus(editor);
		ui.start();
		await terminal.waitForRender();
		const viewport = terminal.getViewport();
		const scrollback = terminal.getScrollBuffer();
		editor.setWorkingStatusIndicator(undefined);
		working.dispose();
		ui.stop();

		return {
			...options,
			viewport,
			scrollback,
			writes: terminal.getWrites(),
		};
	} finally {
		restore();
	}
}

/** Plain viewport text with host-specific paths, version strings, ANSI and trailing spaces removed. */
export function normalizeFrameLines(lines: readonly string[]): string {
	const home = homedir().replaceAll("\\", "/");
	const temp = tmpdir().replaceAll("\\", "/");
	return lines
		.map((line) => {
			let text = stripTerminalSequences(line).replace(/\s+$/u, "").replaceAll("\\", "/");
			// Temp often lives under home (Windows), so replace the longer temp path first.
			if (temp) text = text.replaceAll(temp, "<tmp>");
			if (home) text = text.replaceAll(home, "~");
			if (VERSION) text = text.replaceAll(VERSION, "<version>");
			return text;
		})
		.join("\n");
}

export function normalizedViewport(frame: FrameResult): string {
	return `${normalizeFrameLines(frame.viewport)}\n`;
}

export function frameGoldenName(frame: FrameOptions): string {
	return `shell-frame-${frame.mode}-${frame.width}x${frame.height}.txt`;
}

/** Read the committed golden, or write it when explicitly requested for a reviewed update. */
export function readFrameGolden(frame: FrameResult): string {
	const name = frameGoldenName(frame);
	const path = join(GOLDEN_DIR, name);
	const actual = normalizedViewport(frame);
	if (process.env.OPENZEN_UPDATE_FRAME_GOLDENS === "1") {
		mkdirSync(GOLDEN_DIR, { recursive: true });
		writeFileSync(path, actual);
		return actual;
	}
	try {
		return readFileSync(path, "utf8").replaceAll("\r\n", "\n");
	} catch {
		throw new Error(
			`Missing frame golden ${name}. Rerun with OPENZEN_UPDATE_FRAME_GOLDENS=1, review the generated frame, then rerun without it.`,
		);
	}
}

/** Color SGR only (basic, bright, 256 and truecolor foreground/background, underline color). */
const SGR_PATTERN = /\x1b\[([0-9;]*)m/g;
const COLOR_SGR_PARAMS = new Set<string>();
for (let code = 30; code <= 37; code++) COLOR_SGR_PARAMS.add(String(code));
for (let code = 40; code <= 47; code++) COLOR_SGR_PARAMS.add(String(code));
for (let code = 90; code <= 97; code++) COLOR_SGR_PARAMS.add(String(code));
for (let code = 100; code <= 107; code++) COLOR_SGR_PARAMS.add(String(code));
COLOR_SGR_PARAMS.add("38");
COLOR_SGR_PARAMS.add("39");
COLOR_SGR_PARAMS.add("48");
COLOR_SGR_PARAMS.add("49");
COLOR_SGR_PARAMS.add("58");
COLOR_SGR_PARAMS.add("59");

/** Return SGR sequences containing a color setter or reset, including combined sequences. */
export function findColorSgr(text: string): string[] {
	const matches: string[] = [];
	for (const match of text.matchAll(SGR_PATTERN)) {
		const params = (match[1] ?? "").split(";");
		if (params.some((param) => COLOR_SGR_PARAMS.has(param))) matches.push(match[0]);
	}
	return matches;
}

export function maxVisibleWidth(lines: readonly string[]): number {
	return lines.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
}
