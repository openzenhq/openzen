/**
 * The startup welcome card: an ensō mark painted with the theme's accent -> link -> success
 * gradient, the half-block wordmark and version beside it, a per-session tip, and the key hints.
 *
 * The layout follows omp's welcome card: the lockup is centered as one block, the tip is centered
 * and wraps at 72 columns, and the intro sweeps the gradient. Narrow terminals drop the wordmark,
 * then the mark, then everything, so no row ever exceeds the terminal width.
 */

import {
	type Color,
	type Component,
	colorToRgb,
	getTerminalColorMode,
	rgbColor,
	type TUI,
	visibleWidth,
	wrapTextWithAnsi,
} from "@openzenhq/pi-tui";
import { APP_NAME } from "../../../config.ts";
import { theme } from "../theme/theme.ts";

/** The ensō mark: an open ring, one block per cell. */
const MARK: readonly string[] = ["   ██████   ", " ██      ██ ", "██        ██", " ██      ██ ", "   ██████   "];

/** `openzen` in a three-row half-block font. */
const WORDMARK: readonly string[] = [
	"▄▀▀▄ █▀▀▄ ▄▀▀▄ █▀▀▄ ▀▀▀█ ▄▀▀▄ █▀▀▄",
	"█  █ █▄▄▀ █▀▀  █  █  ▄▀  █▀▀  █  █",
	"▀▄▄▀ █    ▀▄▄▀ ▀  ▀ █▄▄▄ ▀▄▄▀ ▀  ▀",
];

const MARK_WIDTH = 12;
const WORDMARK_WIDTH = 34;
const LOCKUP_GAP = 4;
const TIP_MEASURE = 72;
const TIP_MIN_WIDTH = 50;
/** Narrowest terminal that shows the key hints. */
const HINT_MIN_WIDTH = 30;
const TIP_MARGIN = 4;
/** Frames the intro gradient advances through. */
const INTRO_FRAMES = 12;
/** Duration of the intro sweep. */
export const WELCOME_INTRO_MS = 1200;

/** One line per tip; picked once per session. */
export const WELCOME_TIPS: readonly string[] = [
	"Type / to browse every command.",
	"Start your prompt with ! to run bash; !! runs it without adding the output to context.",
	`Ask ${APP_NAME} how to use or extend itself.`,
	"Drop files or paste images to attach them.",
	"Queue a follow-up message while the agent works.",
	"/compact compacts the context when it gets long.",
	"/resume reopens an earlier session.",
	"/fork branches a new session from one of your messages.",
	"/hotkeys lists every keyboard shortcut.",
	"Extensions can add commands, tools, and UI.",
];

/** The tip at `roll` in [0, 1): 0 picks the first, 1 (clamped) the last. */
export function pickWelcomeTip(roll: number, tips: readonly string[] = WELCOME_TIPS): string {
	const index = Math.min(tips.length - 1, Math.max(0, Math.floor(roll * tips.length)));
	return tips[index]!;
}

export interface WelcomeHeaderOptions {
	version: string;
	/** The session's tip; undefined hides the tip line. */
	tip: string | undefined;
	getCollapsedHints: () => string;
	getExpandedHints: () => string;
}

type Rgb = readonly [number, number, number];

function gradientStops(): Rgb[] {
	const tokens = ["accent", "mdLink", "success"] as const;
	return tokens.map((token) => {
		const rgb = colorToRgb(theme.colors[token]);
		return [rgb.r, rgb.g, rgb.b] as const;
	});
}

/** The gradient color at diagonal position `t` in [0, 1], interpolated between the stops. */
function gradientColor(stops: readonly Rgb[], t: number): Color {
	const at = t * (stops.length - 1);
	const index = Math.min(stops.length - 2, Math.floor(at));
	const fraction = at - index;
	const from = stops[index]!;
	const to = stops[index + 1]!;
	const channel = (channelIndex: 0 | 1 | 2) =>
		Math.round(from[channelIndex] + (to[channelIndex] - from[channelIndex]) * fraction);
	return rgbColor(channel(0), channel(1), channel(2));
}

/** `art` painted with the gradient running top-left to bottom-right, shifted by `phase`. */
function paintArt(art: readonly string[], phase: number): string[] {
	const stops = gradientStops();
	const width = Math.max(...art.map((row) => row.length));
	const height = art.length;
	const xSpan = Math.max(1, width - 1);
	const ySpan = Math.max(1, height - 1);
	const shift = ((phase % 1) + 1) % 1;
	return art.map((row, y) => {
		let out = "";
		for (let x = 0; x < row.length; x++) {
			const char = row[x]!;
			if (char === " ") {
				out += char;
				continue;
			}
			const base = (x / xSpan + y / ySpan) / 2;
			out += theme.style(char, { fg: gradientColor(stops, (base + shift) % 1) });
		}
		return out;
	});
}

/** `rows` indented as one block whose widest line centers in `width`. */
function centerBlock(rows: readonly string[], width: number, blockWidth: number): string[] {
	const indent = Math.max(0, Math.floor((width - blockWidth) / 2));
	return rows.map((row) => (" ".repeat(indent) + row).trimEnd());
}

function centerLine(line: string, width: number): string {
	const indent = Math.max(0, Math.floor((width - visibleWidth(line)) / 2));
	return (" ".repeat(indent) + line).trimEnd();
}

/** Every line wrapped to `width`, preserving ANSI sequences. */
function wrap(text: string, width: number): string[] {
	const measure = Math.max(1, width);
	return text.split("\n").flatMap((line) => wrapTextWithAnsi(line, measure));
}

function tipRows(tip: string | undefined, width: number): string[] {
	if (tip === undefined || width < TIP_MIN_WIDTH) return [];
	const label = theme.fg("customMessageLabel", "Tip: ");
	const body = theme.style(tip, { fg: "muted", italic: true });
	const measure = Math.min(TIP_MEASURE, width - TIP_MARGIN);
	return wrap(label + body, measure).map((line) => centerLine(line, width));
}

function hintRows(text: string, width: number): string[] {
	if (text.length === 0) return [];
	return wrap(text, width - TIP_MARGIN).map((line) => centerLine(line, width));
}

function lockupRows(version: string, width: number, phase: number): string[] {
	const versionText = theme.fg("dim", `v${version}`);
	const beside = ["", ...WORDMARK.map((row) => theme.style(row, { fg: "text", bold: true })), versionText];
	const lockupWidth = MARK_WIDTH + LOCKUP_GAP + Math.max(WORDMARK_WIDTH, visibleWidth(versionText));
	if (width - 2 >= lockupWidth) {
		const art = paintArt(MARK, phase);
		const rows = art.map((row, index) => row + " ".repeat(LOCKUP_GAP) + (beside[index] ?? ""));
		return centerBlock(rows, width, lockupWidth);
	}
	if (width - 2 >= MARK_WIDTH) return centerBlock(paintArt(MARK, phase), width, MARK_WIDTH);
	const name = theme.fg("accent", APP_NAME);
	const withVersion = `${name} ${versionText}`;
	const text = visibleWidth(withVersion) <= width - 2 ? withVersion : name;
	return visibleWidth(text) <= width - 2 ? [centerLine(text, width)] : [];
}

export class WelcomeHeader implements Component {
	private readonly options: WelcomeHeaderOptions;
	private expanded = false;
	private progress = 1;
	private cache:
		| { readonly width: number; readonly expanded: boolean; readonly step: number; readonly rows: readonly string[] }
		| undefined;

	constructor(options: WelcomeHeaderOptions) {
		this.options = options;
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.invalidate();
	}

	/** Intro progress in [0, 1]; 1 is the resting gradient. */
	setIntroProgress(progress: number): void {
		const next = Math.min(1, Math.max(0, progress));
		if (next === this.progress) return;
		this.progress = next;
		this.invalidate();
	}

	invalidate(): void {
		this.cache = undefined;
	}

	render(width: number): readonly string[] {
		if (width < 6) return [];
		const step = Math.round(this.progress * INTRO_FRAMES);
		const cached = this.cache;
		if (cached && cached.width === width && cached.expanded === this.expanded && cached.step === step) {
			return cached.rows;
		}

		const rows: string[] = [...lockupRows(this.options.version, width, step / INTRO_FRAMES)];
		const tip = tipRows(this.options.tip, width);
		if (tip.length > 0) rows.push("", ...tip);
		const hints =
			width >= HINT_MIN_WIDTH
				? hintRows(this.expanded ? this.options.getExpandedHints() : this.options.getCollapsedHints(), width)
				: [];
		if (hints.length > 0) rows.push("", ...hints);

		this.cache = { width, expanded: this.expanded, step, rows };
		return rows;
	}
}

/**
 * Sweep the welcome gradient once and settle on the resting mark. Does nothing when the terminal
 * asked for no color, where the sweep would be invisible.
 */
export function playWelcomeIntro(
	ui: Pick<TUI, "requestRender">,
	header: WelcomeHeader,
	durationMs = WELCOME_INTRO_MS,
): void {
	if (getTerminalColorMode() === "none") return;
	const duration = Math.max(1, durationMs);
	const start = Date.now();
	header.setIntroProgress(0);
	ui.requestRender();
	const timer = setInterval(
		() => {
			header.setIntroProgress(Math.min(1, (Date.now() - start) / duration));
			ui.requestRender();
		},
		Math.max(16, Math.round(duration / INTRO_FRAMES)),
	);
	const settle = setTimeout(() => {
		clearInterval(timer);
		header.setIntroProgress(1);
		ui.requestRender();
	}, duration);
	timer.unref?.();
	settle.unref?.();
}
