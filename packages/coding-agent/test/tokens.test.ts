import type { TerminalProfile } from "@openzenhq/pi-tui";
import { describe, expect, it } from "vitest";
import {
	type DesignTokens,
	densityForWidth,
	resolveDesignTokens,
	type SymbolTokens,
} from "../src/modes/interactive/presentation/tokens.ts";
import { getThemeByName, initTheme, type Theme, theme } from "../src/modes/interactive/theme/theme.ts";

function profile(overrides: Partial<TerminalProfile> = {}): TerminalProfile {
	return { colorDepth: "truecolor", unicode: true, host: "unix", tmux: false, ...overrides };
}

function darkTheme(): Theme {
	const theme = getThemeByName("dark");
	if (!theme) throw new Error("dark theme not found");
	return theme;
}

function tokens(
	overrides: { width?: number; profile?: Partial<TerminalProfile>; motion?: "full" | "reduced" | "none" } = {},
) {
	return resolveDesignTokens({
		width: overrides.width ?? 80,
		profile: profile(overrides.profile),
		theme: darkTheme(),
		motion: overrides.motion,
	});
}

function allSymbols(symbols: SymbolTokens): string[] {
	return [
		symbols.pending,
		symbols.success,
		symbols.error,
		symbols.warning,
		symbols.bullet,
		symbols.arrow,
		symbols.input,
		symbols.output,
		symbols.expand,
		symbols.collapse,
		symbols.diffAdded,
		symbols.diffRemoved,
		symbols.ellipsis,
		symbols.borderH,
		symbols.borderV,
		...symbols.spinner,
	];
}

describe("design token colors", () => {
	it("maps semantic roles onto existing theme tokens", () => {
		expect(tokens().color).toEqual({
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
			toolPendingBg: "toolPendingBg",
			toolSuccessBg: "toolSuccessBg",
			toolErrorBg: "toolErrorBg",
			diffAdded: "toolDiffAdded",
			diffRemoved: "toolDiffRemoved",
			diffContext: "toolDiffContext",
			userMessageBg: "userMessageBg",
			selectedBg: "selectedBg",
		});
	});
});

describe("design token density", () => {
	it("uses compact below 90 columns and comfortable from 90", () => {
		expect(densityForWidth(80)).toBe("compact");
		expect(densityForWidth(89)).toBe("compact");
		expect(densityForWidth(90)).toBe("comfortable");
		expect(densityForWidth(120)).toBe("comfortable");
	});

	it("derives spacing from density", () => {
		const compact = tokens({ width: 80 });
		const comfortable = tokens({ width: 120 });
		expect(compact.density).toBe("compact");
		expect(compact.spacing).toEqual({ none: 0, xs: 1, sm: 1, md: 2, lg: 3, cardPadX: 1, cardGap: 0 });
		expect(comfortable.density).toBe("comfortable");
		expect(comfortable.spacing).toEqual({ none: 0, xs: 1, sm: 2, md: 3, lg: 4, cardPadX: 2, cardGap: 1 });
	});
});

describe("design token symbols", () => {
	it("uses the Unicode preset by default", () => {
		const symbols = tokens().symbols;
		expect(symbols.success).toBe("✓");
		expect(symbols.bullet).toBe("•");
		expect(symbols.spinner).toHaveLength(10);
	});

	it("uses an all-ASCII preset when the profile disables unicode", () => {
		const symbols = tokens({ profile: { unicode: false } }).symbols;
		expect(symbols.success).toBe("ok");
		expect(symbols.bullet).toBe("*");
		expect(symbols.spinner).toEqual(["-", "\\", "|", "/"]);
		for (const symbol of allSymbols(symbols)) {
			expect(symbol).toMatch(/^[\x00-\x7F]+$/);
		}
	});
});

describe("design token motion", () => {
	it("defaults to full motion", () => {
		const motion = tokens().motion;
		expect(motion.level).toBe("full");
		expect(motion.spinnerFrames).toHaveLength(10);
		expect(motion.spinnerIntervalMs).toBe(80);
		expect(motion.streamingReveal).toBe(true);
	});

	it("keeps one static frame for reduced motion", () => {
		const motion = tokens({ motion: "reduced" }).motion;
		expect(motion.level).toBe("reduced");
		expect(motion.spinnerFrames).toEqual(["⠋"]);
		expect(motion.spinnerIntervalMs).toBe(0);
		expect(motion.streamingReveal).toBe(false);
	});

	it("disables the spinner and reveal for no motion", () => {
		const motion = tokens({ motion: "none" }).motion;
		expect(motion.level).toBe("none");
		expect(motion.spinnerFrames).toEqual([]);
		expect(motion.spinnerIntervalMs).toBe(0);
		expect(motion.streamingReveal).toBe(false);
	});
});

describe("design token cache", () => {
	it("reuses tokens for the same width bucket, profile, theme, and motion", () => {
		const theme = darkTheme();
		const first = resolveDesignTokens({ width: 80, profile: profile(), theme });
		const sameBucket = resolveDesignTokens({ width: 89, profile: profile(), theme });
		expect(sameBucket).toBe(first);

		const noMotion = resolveDesignTokens({ width: 80, profile: profile(), theme, motion: "none" });
		expect(noMotion).not.toBe(first);
	});

	it("invalidates on width bucket, profile identity, and theme identity", () => {
		const theme = darkTheme();
		const base: DesignTokens = resolveDesignTokens({ width: 80, profile: profile(), theme });

		expect(resolveDesignTokens({ width: 90, profile: profile(), theme })).not.toBe(base);
		expect(resolveDesignTokens({ width: 80, profile: profile({ colorDepth: "256" }), theme })).not.toBe(base);
		expect(resolveDesignTokens({ width: 80, profile: profile({ unicode: false }), theme })).not.toBe(base);
		expect(resolveDesignTokens({ width: 80, profile: profile({ host: "conhost" }), theme })).not.toBe(base);
		expect(resolveDesignTokens({ width: 80, profile: profile({ tmux: true }), theme })).not.toBe(base);
		expect(resolveDesignTokens({ width: 80, profile: profile(), theme: darkTheme() })).not.toBe(base);
	});

	it("invalidates when the global theme proxy resolves to a new theme", () => {
		initTheme("dark");
		const first = resolveDesignTokens({ width: 80, profile: profile(), theme });
		initTheme("light");
		const second = resolveDesignTokens({ width: 80, profile: profile(), theme });
		initTheme("dark");
		expect(second).not.toBe(first);
	});
});
