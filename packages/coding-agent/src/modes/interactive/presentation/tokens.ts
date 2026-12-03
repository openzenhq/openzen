/**
 * Design tokens for new presentation code.
 *
 * The color map names existing theme tokens; it does not copy colors. Spacing, symbols and motion
 * are the parts the theme contract does not cover. Existing components keep their literals until
 * they are migrated in a later batch.
 */

import type { TerminalProfile } from "@openzenhq/pi-tui";
import { getCurrentThemeInstance, theme as globalTheme, type Theme } from "../theme/theme.ts";
import type { ThemeBg, ThemeColor } from "../theme/theme-tokens.ts";

export type Density = "compact" | "comfortable";
export type MotionLevel = "full" | "reduced" | "none";
export type SymbolMode = "ascii" | "unicode";

export interface SemanticColorTokens {
	text: ThemeColor;
	muted: ThemeColor;
	dim: ThemeColor;
	accent: ThemeColor;
	border: ThemeColor;
	borderMuted: ThemeColor;
	success: ThemeColor;
	warning: ThemeColor;
	error: ThemeColor;
	toolTitle: ThemeColor;
	toolOutput: ThemeColor;
	diffAdded: ThemeColor;
	diffRemoved: ThemeColor;
	diffContext: ThemeColor;
	toolPendingBg: ThemeBg;
	toolSuccessBg: ThemeBg;
	toolErrorBg: ThemeBg;
	userMessageBg: ThemeBg;
	selectedBg: ThemeBg;
}

export interface SpacingTokens {
	none: number;
	xs: number;
	sm: number;
	md: number;
	lg: number;
	cardPadX: number;
	cardGap: number;
}

export interface SymbolTokens {
	pending: string;
	success: string;
	error: string;
	warning: string;
	bullet: string;
	arrow: string;
	input: string;
	output: string;
	expand: string;
	collapse: string;
	diffAdded: string;
	diffRemoved: string;
	ellipsis: string;
	borderH: string;
	borderV: string;
	spinner: readonly string[];
}

export interface MotionTokens {
	level: MotionLevel;
	spinnerFrames: readonly string[];
	spinnerIntervalMs: number;
	streamingReveal: boolean;
}

export interface DesignTokens {
	density: Density;
	color: SemanticColorTokens;
	spacing: SpacingTokens;
	symbols: SymbolTokens;
	motion: MotionTokens;
}

const COLOR_TOKENS: SemanticColorTokens = {
	text: "text",
	muted: "muted",
	dim: "dim",
	accent: "accent",
	border: "border",
	borderMuted: "borderMuted",
	success: "success",
	warning: "warning",
	error: "error",
	toolTitle: "toolTitle",
	toolOutput: "toolOutput",
	diffAdded: "toolDiffAdded",
	diffRemoved: "toolDiffRemoved",
	diffContext: "toolDiffContext",
	toolPendingBg: "toolPendingBg",
	toolSuccessBg: "toolSuccessBg",
	toolErrorBg: "toolErrorBg",
	userMessageBg: "userMessageBg",
	selectedBg: "selectedBg",
};

const UNICODE_SYMBOLS: SymbolTokens = {
	pending: "…",
	success: "✓",
	error: "✗",
	warning: "!",
	bullet: "•",
	arrow: "→",
	input: "↑",
	output: "↓",
	expand: "▸",
	collapse: "▾",
	diffAdded: "+",
	diffRemoved: "-",
	ellipsis: "…",
	borderH: "─",
	borderV: "│",
	spinner: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
};

const ASCII_SYMBOLS: SymbolTokens = {
	pending: ".",
	success: "ok",
	error: "err",
	warning: "!",
	bullet: "*",
	arrow: "->",
	input: "in",
	output: "out",
	expand: ">",
	collapse: "v",
	diffAdded: "+",
	diffRemoved: "-",
	ellipsis: "...",
	borderH: "-",
	borderV: "|",
	spinner: ["-", "\\", "|", "/"],
};

const COMPACT_SPACING: SpacingTokens = {
	none: 0,
	xs: 1,
	sm: 1,
	md: 2,
	lg: 3,
	cardPadX: 1,
	cardGap: 0,
};

const COMFORTABLE_SPACING: SpacingTokens = {
	none: 0,
	xs: 1,
	sm: 2,
	md: 3,
	lg: 4,
	cardPadX: 2,
	cardGap: 1,
};

const SPINNER_INTERVAL_MS = 80;

/** 80x24 is the required small-terminal baseline; below 90 columns compact is forced. */
export function densityForWidth(width: number): Density {
	return width < 90 ? "compact" : "comfortable";
}

function profileIdentity(profile: TerminalProfile): string {
	return `${profile.colorDepth}|${profile.unicode ? "unicode" : "ascii"}|${profile.host}|${profile.tmux ? "tmux" : "plain"}`;
}

function createMotion(level: MotionLevel, symbols: SymbolTokens): MotionTokens {
	return {
		level,
		spinnerFrames: level === "none" ? [] : level === "reduced" ? symbols.spinner.slice(0, 1) : symbols.spinner,
		spinnerIntervalMs: level === "full" ? SPINNER_INTERVAL_MS : 0,
		streamingReveal: level === "full",
	};
}

const tokenCache = new WeakMap<Theme, Map<string, DesignTokens>>();

/** The proxy identity is stable; cache by the concrete instance it currently points at. */
function resolveThemeIdentity(theme: Theme): Theme {
	return theme === globalTheme ? (getCurrentThemeInstance() ?? theme) : theme;
}

/**
 * Resolve tokens for a width, terminal profile, theme and motion level.
 *
 * The cache key includes the profile identity, density bucket, motion level and the theme object
 * identity, so a terminal, layout, settings or theme change produces a new token object.
 */
export function resolveDesignTokens(input: {
	width: number;
	profile: TerminalProfile;
	theme: Theme;
	motion?: MotionLevel;
}): DesignTokens {
	const density = densityForWidth(input.width);
	const motion = input.motion ?? "full";
	const symbolMode: SymbolMode = input.profile.unicode ? "unicode" : "ascii";
	const key = `${profileIdentity(input.profile)}|${density}|${motion}|${symbolMode}`;
	const themeIdentity = resolveThemeIdentity(input.theme);

	let byKey = tokenCache.get(themeIdentity);
	const cached = byKey?.get(key);
	if (cached) return cached;

	const symbols = symbolMode === "ascii" ? ASCII_SYMBOLS : UNICODE_SYMBOLS;
	const tokens: DesignTokens = {
		density,
		color: COLOR_TOKENS,
		spacing: density === "compact" ? COMPACT_SPACING : COMFORTABLE_SPACING,
		symbols,
		motion: createMotion(motion, symbols),
	};
	if (!byKey) {
		byKey = new Map<string, DesignTokens>();
		tokenCache.set(themeIdentity, byKey);
	}
	byKey.set(key, tokens);
	return tokens;
}
