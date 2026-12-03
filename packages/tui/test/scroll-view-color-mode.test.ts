import assert from "node:assert";
import { describe, it } from "node:test";
import { ScrollView } from "../src/components/scroll-view.ts";
import { Text } from "../src/components/text.ts";

const ENV_KEYS = ["NO_COLOR", "TERM", "COLORTERM", "OPENZEN_TRUE_COLOR"] as const;

function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => T): T {
	const saved: Record<string, string | undefined> = {};
	for (const key of ENV_KEYS) {
		saved[key] = process.env[key];
		delete process.env[key];
	}
	try {
		for (const [key, value] of Object.entries(overrides)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		return fn();
	} finally {
		for (const key of ENV_KEYS) {
			if (saved[key] === undefined) delete process.env[key];
			else process.env[key] = saved[key];
		}
	}
}

function defaultStyles() {
	const view = new ScrollView(new Text("x", 0, 0), { scrollbar: "always" });
	return { track: view.scrollbarTrackStyle("|"), thumb: view.scrollbarThumbStyle("#") };
}

describe("ScrollView default scrollbar styles", () => {
	it("keeps the legacy color SGR outside no-color mode", () => {
		withEnv({ TERM: "xterm-256color", COLORTERM: "truecolor" }, () => {
			assert.deepStrictEqual(defaultStyles(), { track: "\x1b[90m|\x1b[39m", thumb: "\x1b[37m#\x1b[39m" });
		});
	});

	it("emits no color SGR when NO_COLOR is set", () => {
		withEnv({ NO_COLOR: "1", TERM: "xterm-256color" }, () => {
			assert.deepStrictEqual(defaultStyles(), { track: "|", thumb: "#" });
		});
	});

	it("emits no color SGR for TERM=dumb", () => {
		withEnv({ TERM: "dumb" }, () => {
			assert.deepStrictEqual(defaultStyles(), { track: "|", thumb: "#" });
		});
	});
});
