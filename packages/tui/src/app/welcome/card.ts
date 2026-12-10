/**
 * The startup welcome card.
 *
 * Ported from the interactive mode's welcome header, but domain-free: `WelcomeFacts` supplies the
 * mark, wordmark, name, tip, and hints, and `ShellTheme` supplies the semantic colors, color mode,
 * and effect flags. The shell owns intro timing; this component only renders the phase it is given.
 *
 * The lockup centers as one block. Narrow terminals drop the wordmark, then fall back to the plain
 * name, and finally to no rows, so no row ever exceeds the width. `resources` is intentionally
 * ignored; only the details layer renders it.
 */

import { rgbColor, styleText, type TerminalColorMode } from "../../colors.ts";
import type { Component } from "../../tui.ts";
import { visibleWidth, wrapTextWithAnsi } from "../../utils.ts";
import type { WelcomeFacts } from "../facts.ts";
import type { ShellRgb, ShellTheme } from "../theme/contract.ts";

const LOCKUP_GAP = 4;
const TIP_MEASURE = 72;
const TIP_MIN_WIDTH = 50;
const HINT_MIN_WIDTH = 30;
const TIP_MARGIN = 4;
/** Rounds the shell-driven intro progress into a few cacheable frames. */
const INTRO_FRAMES = 12;
/** A full turn would alias progress 0 and 1; half a turn keeps the start and settled marks distinct. */
const INTRO_TURNS = 0.5;

interface WelcomeCache {
	readonly width: number;
	readonly expanded: boolean;
	readonly step: number;
	readonly rows: readonly string[];
}

function artWidth(art: readonly string[]): number {
	let width = 0;
	for (const row of art) width = Math.max(width, visibleWidth(row));
	return width;
}

/** The gradient color at `t` in [0, 1], interpolated between the stops. */
function gradientColor(stops: readonly ShellRgb[], t: number): ShellRgb {
	const at = t * (stops.length - 1);
	const index = Math.min(stops.length - 2, Math.floor(at));
	const fraction = at - index;
	const from = stops[index]!;
	const to = stops[index + 1]!;
	return {
		r: Math.round(from.r + (to.r - from.r) * fraction),
		g: Math.round(from.g + (to.g - from.g) * fraction),
		b: Math.round(from.b + (to.b - from.b) * fraction),
	};
}

/**
 * The terminal color mode for per-cell gradient painting, or undefined when the mark should be
 * painted with the static accent color instead. `16` counts as reduced: fine-grained RGB would be
 * downgraded by the terminal anyway, so use the semantic accent like the no-color path.
 */
function gradientColorMode(theme: ShellTheme): TerminalColorMode | undefined {
	if (!theme.effects.gradient) return undefined;
	switch (theme.colorMode) {
		case "truecolor":
			return "truecolor";
		case "256":
			return "256color";
		case "16":
		case "none":
			return undefined;
	}
}

/** `art` painted with the gradient running top-left to bottom-right, shifted by `phase`. */
function paintArt(art: readonly string[], theme: ShellTheme, phase: number): string[] {
	const mode = gradientColorMode(theme);
	const stops: readonly ShellRgb[] | undefined =
		mode === undefined ? undefined : [theme.rgb("accent"), theme.rgb("link"), theme.rgb("success")];
	const xSpan = Math.max(1, artWidth(art) - 1);
	const ySpan = Math.max(1, art.length - 1);
	const shift = (((phase * INTRO_TURNS) % 1) + 1) % 1;

	return art.map((row, y) => {
		let out = "";
		for (let x = 0; x < row.length; x++) {
			const char = row[x]!;
			if (char === " ") {
				out += char;
				continue;
			}
			if (mode === undefined || stops === undefined) {
				out += theme.fg("accent", char);
				continue;
			}
			const t = ((x / xSpan + y / ySpan) / 2 + shift) % 1;
			const rgb = gradientColor(stops, t);
			out += styleText(char, { fg: rgbColor(rgb.r, rgb.g, rgb.b) }, mode);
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

function tipRows(tip: string | undefined, width: number, theme: ShellTheme): string[] {
	if (tip === undefined || width < TIP_MIN_WIDTH) return [];
	const measure = Math.max(1, Math.min(TIP_MEASURE, width - TIP_MARGIN));
	return wrap(tip, measure).map((line) => centerLine(theme.fg("dim", theme.style(line, { italic: true })), width));
}

function hintRows(text: string, width: number, theme: ShellTheme): string[] {
	if (text.length === 0) return [];
	return wrap(text, width - TIP_MARGIN).map((line) => centerLine(theme.fg("dim", line), width));
}

function lockupRows(facts: WelcomeFacts, theme: ShellTheme, width: number, phase: number): string[] {
	const markWidth = artWidth(facts.mark);
	const wordmarkWidth = artWidth(facts.wordmark);
	const versionText = theme.fg("dim", `v${facts.version}`);
	const beside = ["", ...facts.wordmark.map((row) => theme.style(row.trimEnd(), { bold: true })), versionText];
	const lockupWidth = markWidth + LOCKUP_GAP + Math.max(wordmarkWidth, visibleWidth(versionText));

	if (facts.mark.length > 0 && facts.wordmark.length > 0 && width - 2 >= lockupWidth) {
		const art = paintArt(facts.mark, theme, phase);
		const height = Math.max(art.length, beside.length);
		const rows = Array.from({ length: height }, (_, index) => {
			const markRow = art[index] ?? " ".repeat(markWidth);
			return markRow + " ".repeat(LOCKUP_GAP) + (beside[index] ?? "");
		});
		return centerBlock(rows, width, lockupWidth);
	}
	if (markWidth > 0 && width - 2 >= markWidth) {
		return centerBlock(paintArt(facts.mark, theme, phase), width, markWidth);
	}
	if (facts.name.length === 0) return [];

	const name = theme.fg("accent", facts.name);
	const withVersion = `${name} ${versionText}`;
	const text = visibleWidth(withVersion) <= width - 2 ? withVersion : name;
	return visibleWidth(text) <= width - 2 ? [centerLine(text, width)] : [];
}

export class WelcomeCard implements Component {
	private facts: WelcomeFacts;
	private theme: ShellTheme;
	private expanded = false;
	private progress = 1;
	private cache: WelcomeCache | undefined;

	constructor(facts: WelcomeFacts, theme: ShellTheme) {
		this.facts = facts;
		this.theme = theme;
	}

	setFacts(facts: WelcomeFacts): void {
		this.facts = facts;
		this.invalidate();
	}

	setTheme(theme: ShellTheme): void {
		this.theme = theme;
		this.invalidate();
	}

	setExpanded(expanded: boolean): void {
		this.expanded = expanded;
		this.invalidate();
	}

	/** Intro progress in [0, 1]; 1 is the resting gradient. The shell drives the timing. */
	setIntroProgress(progress: number): void {
		this.progress = Math.min(1, Math.max(0, progress));
		this.invalidate();
	}

	invalidate(): void {
		this.cache = undefined;
	}

	render(width: number): readonly string[] {
		const maxWidth = Math.max(0, Math.floor(width));
		if (maxWidth < 6) return [];

		const step = Math.round(this.progress * INTRO_FRAMES);
		const cached = this.cache;
		if (cached && cached.width === maxWidth && cached.expanded === this.expanded && cached.step === step) {
			return cached.rows;
		}

		const rows: string[] = [...lockupRows(this.facts, this.theme, maxWidth, step / INTRO_FRAMES)];
		const tip = tipRows(this.facts.tip, maxWidth, this.theme);
		if (tip.length > 0) rows.push("", ...tip);
		const hints =
			maxWidth >= HINT_MIN_WIDTH
				? hintRows(
						this.expanded ? (this.facts.expandedHints ?? this.facts.hints) : this.facts.hints,
						maxWidth,
						this.theme,
					)
				: [];
		if (hints.length > 0) rows.push("", ...hints);

		this.cache = { width: maxWidth, expanded: this.expanded, step, rows };
		return rows;
	}
}
