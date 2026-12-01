import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { SessionManager } from "../../src/core/session-manager.ts";

const temporaryDirectories: string[] = [];

// --import takes a module specifier, not a filesystem path.
const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../../src/experimental/source-resolver.ts")).href;
const appendWorkerPath = resolve(__dirname, "fixtures/append-worker.ts");

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-session-concurrency-"));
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
	stdout: string;
	stderr: string;
}

function runWorker(scriptPath: string, args: string[]): Promise<ChildResult> {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(process.execPath, ["--import", sourceResolverUrl, scriptPath, ...args], {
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
		child.on("error", reject);
		child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
	});
}

describe("two-process session concurrency", () => {
	test("two processes appending to the same session preserve every record", async () => {
		const dir = createTempDir();
		const sessionDir = join(dir, "sessions");
		const seed = SessionManager.create(dir, sessionDir);
		seed.appendMessage({ role: "user", content: "seed", timestamp: Date.now() });
		seed.flushSync();
		const file = seed.getSessionFile()!;
		seed.dispose();

		const [a, b] = await Promise.all([
			runWorker(appendWorkerPath, [file, sessionDir, "50", "a"]),
			runWorker(appendWorkerPath, [file, sessionDir, "50", "b"]),
		]);
		expect(a.code, a.stderr).toBe(0);
		expect(b.code, b.stderr).toBe(0);

		// The seed message plus both processes' 50 records each, with no loss or corruption.
		const reopened = SessionManager.open(file, sessionDir);
		expect(reopened.getMalformedRecords()).toBe(0);
		expect(reopened.getEntries().filter((entry) => entry.type === "message")).toHaveLength(101);
	}, 60_000);
});
