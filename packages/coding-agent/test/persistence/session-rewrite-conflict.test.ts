import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";

const temporaryDirectories: string[] = [];

const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../../src/experimental/source-resolver.ts")).href;
const writerPath = resolve(__dirname, "fixtures/rewrite-writer.ts");

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-rewrite-conflict-"));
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

describe("SessionStorage.rewrite same-size conflict", () => {
	test("one of two same-size concurrent rewrites reports a conflict", async () => {
		for (let round = 0; round < 5; round++) {
			const dir = createTempDir();
			const barrierDir = join(dir, "barrier");
			mkdirSync(barrierDir, { recursive: true });
			const sessionPath = join(dir, "session.jsonl");
			writeFileSync(sessionPath, "seed\n");

			const a = runWriter([sessionPath, "aaaa\n", "a", barrierDir]);
			const b = runWriter([sessionPath, "bbbb\n", "b", barrierDir]);
			await Promise.all([waitForFile(join(barrierDir, "ready-a")), waitForFile(join(barrierDir, "ready-b"))]);
			writeFileSync(join(barrierDir, "go"), "");

			const results = await Promise.all([a, b]);
			for (const result of results) {
				expect(result.code, result.stderr).toBe(0);
			}
			const outcomes = ["a", "b"].map((id) => readFileSync(join(barrierDir, `result-${id}`), "utf8"));
			// Exactly one writer publishes; the other must see a conflict, never a silent overwrite.
			expect(outcomes.sort()).toEqual(["conflict", "ok"]);

			const finalContent = readFileSync(sessionPath, "utf8");
			expect(["aaaa\n", "bbbb\n"]).toContain(finalContent);
			expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
		}
	}, 120_000);
});
