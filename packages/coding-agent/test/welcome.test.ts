import { setCapabilities } from "@openzenhq/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_NAME } from "../src/config.ts";
import {
	pickWelcomeTip,
	playWelcomeIntro,
	WELCOME_TIPS,
	WelcomeHeader,
} from "../src/modes/interactive/components/welcome.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function useColorDepth(colorDepth: "none" | "256" | "truecolor"): void {
	setCapabilities({ images: null, trueColor: colorDepth === "truecolor", hyperlinks: false, colorDepth });
	initTheme("dark");
}

function makeHeader(overrides: Partial<ConstructorParameters<typeof WelcomeHeader>[0]> = {}): WelcomeHeader {
	return new WelcomeHeader({
		version: "1.2.3",
		tip: "Type / to browse commands.",
		getCollapsedHints: () => "COMPACT HINTS",
		getExpandedHints: () => "EXPANDED\nHINTS",
		...overrides,
	});
}

function plainRows(header: WelcomeHeader, width: number): string[] {
	return header.render(width).map(stripAnsi);
}

describe("WelcomeHeader", () => {
	beforeEach(() => useColorDepth("truecolor"));
	afterEach(() => vi.useRealTimers());

	it("picks the first and last tip from the roll", () => {
		expect(pickWelcomeTip(0)).toBe(WELCOME_TIPS[0]);
		expect(pickWelcomeTip(0.999999)).toBe(WELCOME_TIPS.at(-1));
	});

	it("renders the lockup, version, tip, and collapsed hints", () => {
		const output = plainRows(makeHeader(), 100).join("\n");

		expect(output).toContain("v1.2.3");
		expect(output).toContain("Tip: Type / to browse commands.");
		expect(output).toContain("COMPACT HINTS");
		expect(output).not.toContain("EXPANDED");
	});

	it("centers the lockup as one block", () => {
		const header = makeHeader();
		const narrow = plainRows(header, 100).find((line) => line.includes("▄▀▀▄"));
		const wide = plainRows(header, 120).find((line) => line.includes("▄▀▀▄"));

		expect(narrow).toBeDefined();
		expect(wide).toBeDefined();
		expect(wide!.indexOf("▄▀▀▄") - narrow!.indexOf("▄▀▀▄")).toBe(10);
	});

	it("keeps every row within the terminal width", () => {
		for (const width of [100, 80, 52, 40, 20, 12]) {
			for (const row of plainRows(makeHeader(), width)) {
				expect(stripAnsi(row).length).toBeLessThanOrEqual(width);
			}
		}
	});

	it("drops to the mark alone when the lockup does not fit", () => {
		const output = plainRows(makeHeader(), 40).join("\n");

		expect(output).toContain("██████");
		expect(output).not.toContain("▄▀▀▄");
		expect(output).not.toContain("v1.2.3");
		expect(output).not.toContain("Tip:");
	});

	it("drops to the text wordmark on a very narrow terminal", () => {
		const output = plainRows(makeHeader(), 12).join("\n");

		expect(output).toContain(APP_NAME);
		expect(output).not.toContain("██████");
	});

	it("drops the hints when the terminal is too narrow", () => {
		const output = plainRows(makeHeader(), 12).join("\n");

		expect(output).toContain(APP_NAME);
		expect(output).not.toContain("COMPACT");
	});

	it("renders nothing below six columns", () => {
		expect(makeHeader().render(5)).toEqual([]);
	});

	it("swaps the compact hints for the expanded hints", () => {
		const header = makeHeader();
		header.setExpanded(true);
		const output = plainRows(header, 100).join("\n");

		expect(output).toContain("EXPANDED");
		expect(output).toContain("HINTS");
		expect(output).not.toContain("COMPACT");
	});

	it("emits no color SGR when color is disabled", () => {
		useColorDepth("none");
		const output = makeHeader().render(100).join("\n");

		expect(output).not.toContain("\x1b[38;");
		expect(output).not.toContain("\x1b[48;");
	});

	it("paints the mark with a truecolor gradient", () => {
		const output = makeHeader().render(100).join("\n");

		expect(output).toContain("\x1b[38;2;");
	});

	it("advances the intro gradient", () => {
		const header = makeHeader();
		header.setIntroProgress(0.5);
		const midway = header.render(100).slice(0, 5).join("\n");
		header.setIntroProgress(1);
		const settled = header.render(100).slice(0, 5).join("\n");

		expect(midway).not.toBe(settled);
	});

	it("plays the intro and settles on the resting gradient", () => {
		vi.useFakeTimers();
		const header = makeHeader();
		const setProgress = vi.spyOn(header, "setIntroProgress");
		const ui = { requestRender: vi.fn() };

		playWelcomeIntro(ui, header, 1000);
		expect(ui.requestRender).toHaveBeenCalled();
		expect(setProgress).toHaveBeenCalledWith(0);

		vi.advanceTimersByTime(1000);
		expect(setProgress).toHaveBeenLastCalledWith(1);
	});

	it("skips the intro when the terminal has no color", () => {
		vi.useFakeTimers();
		useColorDepth("none");
		const header = makeHeader();
		const setProgress = vi.spyOn(header, "setIntroProgress");

		playWelcomeIntro({ requestRender: vi.fn() }, header, 1000);
		vi.advanceTimersByTime(1000);

		expect(setProgress).not.toHaveBeenCalled();
	});
});
