import assert from "node:assert";
import { describe, it } from "node:test";
import { detectTerminalProfile } from "../src/terminal-profile.ts";

function detect(env: Record<string, string | undefined>, platform: NodeJS.Platform = "linux") {
	return detectTerminalProfile(env, platform);
}

describe("detectTerminalProfile color depth", () => {
	it("treats a non-empty NO_COLOR as no color", () => {
		assert.strictEqual(detect({ NO_COLOR: "1", COLORTERM: "truecolor" }).colorDepth, "none");
		assert.strictEqual(detect({ NO_COLOR: "false", TERM: "xterm-256color" }).colorDepth, "none");
	});

	it("ignores an empty NO_COLOR", () => {
		assert.strictEqual(detect({ NO_COLOR: "", TERM: "xterm-256color" }).colorDepth, "256");
	});

	it("treats TERM=dumb as no color, including case differences", () => {
		assert.strictEqual(detect({ TERM: "dumb" }).colorDepth, "none");
		assert.strictEqual(detect({ TERM: "DUMB" }).colorDepth, "none");
	});

	it("lets NO_COLOR and TERM=dumb win over an explicit truecolor override", () => {
		assert.strictEqual(detect({ NO_COLOR: "1", OPENZEN_TRUE_COLOR: "1" }).colorDepth, "none");
		assert.strictEqual(detect({ TERM: "dumb", OPENZEN_TRUE_COLOR: "1" }).colorDepth, "none");
	});

	it("honors OPENZEN_TRUE_COLOR=1 and =0", () => {
		assert.strictEqual(detect({ OPENZEN_TRUE_COLOR: "1", TERM: "xterm-256color" }).colorDepth, "truecolor");
		assert.strictEqual(detect({ OPENZEN_TRUE_COLOR: "0", COLORTERM: "truecolor" }).colorDepth, "256");
	});

	it("detects truecolor hints from COLORTERM and direct-color TERM entries", () => {
		assert.strictEqual(detect({ COLORTERM: "truecolor" }).colorDepth, "truecolor");
		assert.strictEqual(detect({ COLORTERM: "24bit" }).colorDepth, "truecolor");
		assert.strictEqual(detect({ TERM: "xterm-direct" }).colorDepth, "truecolor");
	});

	it("defaults to 256 colors", () => {
		assert.strictEqual(detect({}).colorDepth, "256");
		assert.strictEqual(detect({ TERM: "xterm-256color" }).colorDepth, "256");
	});
});

describe("detectTerminalProfile unicode", () => {
	it("keeps unicode enabled by default, including no-color sessions", () => {
		assert.strictEqual(detect({}).unicode, true);
		assert.strictEqual(detect({ NO_COLOR: "1" }).unicode, true);
	});

	it("disables unicode for TERM=dumb and OPENZEN_ASCII=1", () => {
		assert.strictEqual(detect({ TERM: "dumb" }).unicode, false);
		assert.strictEqual(detect({ OPENZEN_ASCII: "1" }).unicode, false);
		assert.strictEqual(detect({ OPENZEN_ASCII: "0" }).unicode, true);
	});
});

describe("detectTerminalProfile host", () => {
	it("detects Windows Terminal, WSL, conhost, and unix", () => {
		assert.strictEqual(detect({ WT_SESSION: "session" }, "linux").host, "windows-terminal");
		assert.strictEqual(detect({ WSL_DISTRO_NAME: "Ubuntu" }, "linux").host, "wsl");
		assert.strictEqual(detect({ WSL_INTEROP: "/run/WSL/1_interop" }, "linux").host, "wsl");
		assert.strictEqual(detect({}, "win32").host, "conhost");
		assert.strictEqual(detect({}, "linux").host, "unix");
		assert.strictEqual(detect({}, "darwin").host, "unix");
	});
});

describe("detectTerminalProfile tmux", () => {
	it("reports whether TMUX is set", () => {
		assert.strictEqual(detect({}).tmux, false);
		assert.strictEqual(detect({ TMUX: "" }).tmux, false);
		assert.strictEqual(detect({ TMUX: "/tmp/tmux-1000/default,1234,0" }).tmux, true);
	});
});
