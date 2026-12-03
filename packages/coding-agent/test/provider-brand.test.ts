import { resetCapabilitiesCache, setCapabilities } from "@openzenhq/pi-tui";
import { afterEach, describe, expect, it } from "vitest";
import { getProviderBrandStyle } from "../src/modes/interactive/components/provider-brand.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

function setColorMode(colorDepth: "none" | "256" | "truecolor"): void {
	setCapabilities({
		images: null,
		trueColor: colorDepth !== "256",
		hyperlinks: false,
		colorDepth,
		unicode: true,
		host: "unix",
		tmux: false,
	});
	initTheme("dark");
}

afterEach(() => {
	resetCapabilitiesCache();
	initTheme("dark");
});

describe("provider brand styles", () => {
	it("keeps the animated brand color in truecolor mode", () => {
		setColorMode("truecolor");
		const style = getProviderBrandStyle("openrouter");
		if (!style) throw new Error("openrouter brand style missing");
		expect(style("OpenRouter", 0)).toMatch(/^\x1b\[38;2;\d+;\d+;\d+mOpenRouter\x1b\[39m$/);
	});

	it("emits no color SGR in none mode", () => {
		setColorMode("none");
		const style = getProviderBrandStyle("openrouter");
		if (!style) throw new Error("openrouter brand style missing");
		expect(style("OpenRouter", 0)).toBe("OpenRouter");
	});
});
