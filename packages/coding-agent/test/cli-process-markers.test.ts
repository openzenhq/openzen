import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { APP_NAME } from "../src/config.ts";

const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../src/experimental/source-resolver.ts")).href;
const setupModuleUrl = pathToFileURL(resolve(__dirname, "../src/cli/setup.ts")).href;

function runSetupScript(title?: string): Promise<{ stdout: string; stderr: string }> {
	const titleArgument = title === undefined ? "" : JSON.stringify(title);
	const script = `import { setupCli } from ${JSON.stringify(setupModuleUrl)};
setupCli(${titleArgument});
console.log(JSON.stringify({
	openzenCodingAgent: process.env.OPENZEN_CODING_AGENT ?? null,
	piCodingAgent: process.env.PI_CODING_AGENT ?? null,
	aiAgent: process.env.AI_AGENT ?? null,
}));`;
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.OPENZEN_CODING_AGENT;
	delete env.AI_AGENT;
	// Simulate a parent pi process: setup must remove its marker rather than inherit it.
	env.PI_CODING_AGENT = "true";
	const child = spawn(process.execPath, ["--import", sourceResolverUrl, "--input-type=module", "-e", script], {
		env,
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk) => {
		stdout += chunk.toString();
	});
	child.stderr.on("data", (chunk) => {
		stderr += chunk.toString();
	});
	return new Promise((resolvePromise, reject) => {
		child.on("error", reject);
		child.on("close", () => resolvePromise({ stdout, stderr }));
	});
}

describe("process markers", () => {
	it("emits only the OpenZen coding-agent markers", async () => {
		// The CLI and RPC entry points share setupCli; the RPC entry point only passes a title.
		for (const title of [undefined, `${APP_NAME}-rpc`]) {
			const { stdout, stderr } = await runSetupScript(title);

			expect(stderr).toBe("");
			expect(JSON.parse(stdout.trim())).toEqual({
				openzenCodingAgent: "true",
				piCodingAgent: null,
				aiAgent: APP_NAME,
			});
		}
	}, 120_000);
});
