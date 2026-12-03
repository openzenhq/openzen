import { visibleWidth } from "@openzenhq/pi-tui";
import { describe, expect, it } from "vitest";
import {
	COMPOSER_TEXT,
	FRAME_CWD,
	FRAME_MODES,
	FRAME_SIZES,
	type FrameResult,
	findColorSgr,
	HEADER_MARKER,
	normalizedViewport,
	readFrameGolden,
	renderShellFrame,
} from "./frame-harness.ts";

function expectFrameShape(frame: FrameResult): void {
	expect(frame.viewport).toHaveLength(frame.height);
	for (const line of frame.viewport) {
		expect(visibleWidth(line)).toBeLessThanOrEqual(frame.width);
	}
	const screen = frame.viewport.join("\n");
	expect(screen).toContain(COMPOSER_TEXT);
	expect(screen).toContain(FRAME_CWD);
}

describe("shell frame baseline", () => {
	for (const mode of FRAME_MODES) {
		for (const size of FRAME_SIZES) {
			it(`${mode} ${size.width}x${size.height} color`, async () => {
				const frame = await renderShellFrame({ ...size, mode, variant: "color" });
				expectFrameShape(frame);
				expect(findColorSgr(frame.writes).length).toBeGreaterThan(0);

				if (mode === "regular") {
					expect(frame.scrollback.some((line) => line.includes(HEADER_MARKER))).toBe(true);
					expect(frame.scrollback.length).toBeGreaterThanOrEqual(frame.height);
					if (size.height === 24) {
						expect(frame.viewport.some((line) => line.includes(HEADER_MARKER))).toBe(false);
					}
				}

				expect(normalizedViewport(frame)).toBe(readFrameGolden(frame));
			});
		}
	}
});

describe("shell frame no-color", () => {
	for (const mode of FRAME_MODES) {
		for (const size of FRAME_SIZES) {
			it(`${mode} ${size.width}x${size.height} emits no color SGR`, async () => {
				const color = await renderShellFrame({ ...size, mode, variant: "color" });
				const noColor = await renderShellFrame({ ...size, mode, variant: "no-color" });

				expectFrameShape(noColor);
				expect(findColorSgr(noColor.writes)).toEqual([]);
				expect(normalizedViewport(noColor)).toBe(normalizedViewport(color));
			});
		}
	}
});
