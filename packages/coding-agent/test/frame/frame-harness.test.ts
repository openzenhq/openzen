import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findColorSgr, normalizeFrameLines } from "./frame-harness.ts";

describe("frame color SGR detection", () => {
	it("finds color setters in combined SGR sequences", () => {
		const setter = "\x1b[1;38;2;51;51;51;48;2;255;153;102m";
		expect(findColorSgr(setter)).toEqual([setter]);
		expect(findColorSgr("\x1b[38;5;9m")).toEqual(["\x1b[38;5;9m"]);
	});

	it("finds color resets in combined SGR sequences", () => {
		expect(findColorSgr("\x1b[22;23;24;25;27;28;29;39m")).toEqual(["\x1b[22;23;24;25;27;28;29;39m"]);
	});

	it("ignores attribute-only and default resets", () => {
		expect(findColorSgr("\x1b[1m\x1b[3m\x1b[0m\x1b[22m")).toEqual([]);
	});

	it("finds bright backgrounds and underline color parameters", () => {
		expect(findColorSgr("\x1b[100m\x1b[107m")).toEqual(["\x1b[100m", "\x1b[107m"]);
		expect(findColorSgr("\x1b[58;5;9m\x1b[59m")).toEqual(["\x1b[58;5;9m", "\x1b[59m"]);
		expect(findColorSgr("\x1b[1;58;2;1;2;3;100m")).toEqual(["\x1b[1;58;2;1;2;3;100m"]);
	});
});

describe("frame normalization", () => {
	it("shortens temp paths before home paths, even when temp lives under home", () => {
		const tempFile = join(tmpdir(), "frame.txt");
		const homeFile = join(homedir(), "frame.txt");
		expect(normalizeFrameLines([`${tempFile} | ${homeFile}`])).toBe("<tmp>/frame.txt | ~/frame.txt");
	});

	it("removes trailing spaces and normalizes backslashes", () => {
		expect(normalizeFrameLines(["a\\b   "])).toBe("a/b");
	});
});
