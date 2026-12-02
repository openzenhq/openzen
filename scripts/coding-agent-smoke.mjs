import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_DIR_ENV, CODING_AGENT_NAME, CONFIG_DIR_NAME } from "./coding-agent-identity.mjs";

export const codingAgentName = CODING_AGENT_NAME;

export function smokeTestCodingAgent(directory, runtime = process.execPath) {
	const packageDir = join(directory, "node_modules", codingAgentName);
	const manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
	const appName = manifest.piConfig?.name ?? "openzen";
	const home = mkdtempSync(join(tmpdir(), "pi-coding-agent-smoke-home-"));
	const entry = join(directory, "coding-agent-smoke.mjs");
	const env = {
		PATH: process.env.PATH,
		HOME: home,
		USERPROFILE: home,
		APPDATA: home,
		LOCALAPPDATA: home,
		XDG_CONFIG_HOME: home,
		XDG_CACHE_HOME: home,
		[AGENT_DIR_ENV]: join(home, CONFIG_DIR_NAME, "agent"),
		OPENZEN_OFFLINE: "1",
	};
	for (const name of ["SystemRoot", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT"]) {
		if (process.env[name]) env[name] = process.env[name];
	}
	try {
		writeFileSync(entry, `import assert from "node:assert/strict";
import { createAgentSession, SessionManager, ModelRuntime } from "${codingAgentName}";
assert.equal(typeof createAgentSession, "function");
assert.equal(typeof SessionManager.inMemory, "function");
assert.equal(typeof ModelRuntime.create, "function");
`);
		execFileSync(runtime, [entry], { cwd: directory, env, stdio: ["inherit", "pipe", "pipe"], timeout: 30_000 });
		// Only the declared bins are public entrypoints. The unbundled `dist/cli.js` imports workspace
		// packages that are devDependencies and intentionally not published; it is not a consumer entry.
		const bins =
			typeof manifest.bin === "string"
				? [manifest.bin]
				: Object.values(manifest.bin ?? {}).filter((value) => typeof value === "string");
		if (bins.length === 0) throw new Error(`${codingAgentName} declares no bin entry to smoke test`);
		for (const cli of new Set(bins)) {
			const cliPath = join(packageDir, cli);
			const version = execFileSync(runtime, [cliPath, "--version"], {
				cwd: directory,
				encoding: "utf8",
				env,
				stdio: ["inherit", "pipe", "pipe"],
				timeout: 30_000,
			});
			if (version.trim() !== manifest.version) throw new Error(`Unexpected version from ${cli}: ${version}`);

			const help = execFileSync(runtime, [cliPath, "--help"], {
				cwd: directory,
				encoding: "utf8",
				env,
				stdio: ["inherit", "pipe", "pipe"],
				timeout: 60_000,
			});
			if (!help.includes("Usage:") || !help.includes(appName)) {
				throw new Error(
					`Unexpected help output from ${cli}; expected "Usage:" and "${appName}": ${help.slice(0, 300)}`,
				);
			}
		}
	} finally {
		rmSync(entry, { force: true });
		rmSync(home, { recursive: true, force: true });
	}
	console.log(`Coding-agent offline smoke tests passed (${runtime}): SDK import, --version, --help.`);
}
