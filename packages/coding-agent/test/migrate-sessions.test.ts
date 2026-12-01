import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ENV_AGENT_DIR, ENV_CONFIG_DIR } from "../src/config.ts";

const scriptPath = resolve(__dirname, "../scripts/migrate-sessions.sh");

const temporaryDirectories: string[] = [];

function createTemporaryDirectory(prefix: string): string {
	const directory = mkdtempSync(join(tmpdir(), prefix));
	temporaryDirectories.push(directory);
	return directory;
}

/** Bash accepts forward slashes on every platform; backslashes would escape inside the script. */
function toShellPath(path: string): string {
	return path.replaceAll("\\", "/");
}

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

function runScript(variables: Record<string, string>): string {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env[ENV_AGENT_DIR];
	delete env[ENV_CONFIG_DIR];
	Object.assign(env, variables);
	const result = spawnSync("bash", [toShellPath(scriptPath)], { env, encoding: "utf8" });
	expect(result.error).toBeUndefined();
	expect(result.status).toBe(0);
	return result.stdout;
}

describe("migrate-sessions script", () => {
	it("uses OPENZEN_CODING_AGENT_DIR when it is set", () => {
		const agentDir = createTemporaryDirectory("openzen-migrate-agent-");

		const output = runScript({ [ENV_AGENT_DIR]: toShellPath(agentDir) });

		expect(output).toContain(`No session files found in ${toShellPath(agentDir)}`);
	});

	it("derives <OPENZEN_CONFIG_DIR>/agent when only the config root is set", () => {
		const configDir = createTemporaryDirectory("openzen-migrate-config-");

		const output = runScript({ [ENV_CONFIG_DIR]: toShellPath(configDir) });

		expect(output).toContain(`No session files found in ${toShellPath(join(configDir, "agent"))}`);
	});

	it("prefers OPENZEN_CODING_AGENT_DIR over the config root", () => {
		const configDir = createTemporaryDirectory("openzen-migrate-config-");
		const agentDir = createTemporaryDirectory("openzen-migrate-agent-");

		const output = runScript({ [ENV_CONFIG_DIR]: toShellPath(configDir), [ENV_AGENT_DIR]: toShellPath(agentDir) });

		expect(output).toContain(`No session files found in ${toShellPath(agentDir)}`);
		expect(output).not.toContain(toShellPath(configDir));
	});

	it("expands a leading ~/ in OPENZEN_CONFIG_DIR against HOME", () => {
		const home = createTemporaryDirectory("openzen-migrate-home-");

		const output = runScript({ HOME: home, [ENV_CONFIG_DIR]: "~/migrate-config" });

		expect(output).toContain(basename(home));
		expect(output).toContain("/migrate-config/agent");
		expect(output).not.toContain("~");
	});

	it("expands a bare ~ in OPENZEN_CONFIG_DIR against HOME", () => {
		const home = createTemporaryDirectory("openzen-migrate-home-");

		const output = runScript({ HOME: home, [ENV_CONFIG_DIR]: "~" });

		expect(output).toContain(basename(home));
		expect(output).toContain("/agent");
		expect(output).not.toContain("~");
	});

	it("expands a leading ~/ in OPENZEN_CODING_AGENT_DIR against HOME", () => {
		const home = createTemporaryDirectory("openzen-migrate-home-");

		const output = runScript({ HOME: home, [ENV_AGENT_DIR]: "~/agent-dir" });

		expect(output).toContain(basename(home));
		expect(output).toContain("/agent-dir");
		expect(output).not.toContain("~");
	});
});
