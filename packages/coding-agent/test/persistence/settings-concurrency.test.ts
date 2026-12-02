import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";

const temporaryDirectories: string[] = [];

// --import takes a module specifier, not a filesystem path.
const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../../src/experimental/source-resolver.ts")).href;
const writerPath = resolve(__dirname, "fixtures/settings-writer.ts");

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-settings-concurrency-"));
	temporaryDirectories.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

interface ChildResult {
	code: number | null;
	stderr: string;
}

function runWriter(args: string[]): Promise<ChildResult> {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(process.execPath, ["--import", sourceResolverUrl, writerPath, ...args], {
			stdio: ["ignore", "ignore", "pipe"],
		});
		let stderr = "";
		child.stderr.on("data", (chunk) => {
			stderr += chunk.toString();
		});
		child.on("error", reject);
		child.on("close", (code) => resolvePromise({ code, stderr }));
	});
}

async function waitForFile(path: string, timeoutMs = 10_000): Promise<void> {
	const start = Date.now();
	while (!existsSync(path)) {
		if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${path}`);
		await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
	}
}

describe("settings first-write race", () => {
	test("two processes creating a missing settings file keep both fields", async () => {
		for (let round = 0; round < 10; round++) {
			const dir = createTempDir();
			const agentDir = join(dir, "agent");
			const projectDir = join(dir, "project");
			const barrierDir = join(dir, "barrier");
			mkdirSync(barrierDir, { recursive: true });

			const themeWriter = runWriter([projectDir, agentDir, "theme", "dark", barrierDir]);
			const modelWriter = runWriter([projectDir, agentDir, "defaultModel", "claude-sonnet-5-5", barrierDir]);

			// Both managers have loaded the missing file before either is released to write.
			await Promise.all([
				waitForFile(join(barrierDir, "ready-theme")),
				waitForFile(join(barrierDir, "ready-defaultModel")),
			]);
			writeFileSync(join(barrierDir, "go"), "");

			const results = await Promise.all([themeWriter, modelWriter]);
			for (const result of results) {
				expect(result.code, result.stderr).toBe(0);
			}

			const saved = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
			expect(saved.theme).toBe("dark");
			expect(saved.defaultModel).toBe("claude-sonnet-5-5");
		}
	}, 120_000);

	test("approval mode and theme writes from two processes both survive", async () => {
		for (let round = 0; round < 3; round++) {
			const dir = createTempDir();
			const agentDir = join(dir, "agent");
			const projectDir = join(dir, "project");
			const barrierDir = join(dir, "barrier");
			mkdirSync(barrierDir, { recursive: true });

			const approvalWriter = runWriter([projectDir, agentDir, "approvalMode", "yolo", barrierDir]);
			const themeWriter = runWriter([projectDir, agentDir, "theme", "dark", barrierDir]);

			await Promise.all([
				waitForFile(join(barrierDir, "ready-approvalMode")),
				waitForFile(join(barrierDir, "ready-theme")),
			]);
			writeFileSync(join(barrierDir, "go"), "");

			const results = await Promise.all([approvalWriter, themeWriter]);
			for (const result of results) {
				expect(result.code, result.stderr).toBe(0);
			}

			const saved = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
			expect(saved.approvalMode).toBe("yolo");
			expect(saved.theme).toBe("dark");
		}
	}, 120_000);
});
