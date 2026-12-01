import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { loadSessionFile } from "../../src/core/session-loader.ts";
import { SessionManager } from "../../src/core/session-manager.ts";

const temporaryDirectories: string[] = [];
const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../../src/experimental/source-resolver.ts")).href;
const tornWriterPath = resolve(__dirname, "fixtures/torn-writer.ts");
const rewriteWorkerPath = resolve(__dirname, "fixtures/rewrite-worker.ts");

const HEADER = '{"type":"session","version":3,"id":"loop","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n';

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-session-crash-"));
	temporaryDirectories.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

async function waitForFile(path: string, timeoutMs = 10_000): Promise<void> {
	const start = Date.now();
	while (!existsSync(path)) {
		if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${path}`);
		await new Promise((r) => setTimeout(r, 25));
	}
}

function waitForExit(child: ChildProcess): Promise<void> {
	return new Promise((resolvePromise) => child.on("close", () => resolvePromise()));
}

function messageLine(id: string): string {
	return `${JSON.stringify({
		type: "message",
		id,
		parentId: null,
		timestamp: "2025-01-01T00:00:01Z",
		message: { role: "user", content: id, timestamp: 1 },
	})}\n`;
}

describe("session crash recovery", () => {
	test.skipIf(process.platform === "win32")(
		"recovers a torn tail after SIGKILL mid-append",
		async () => {
			const dir = createTempDir();
			const sessionDir = join(dir, "sessions");
			const seed = SessionManager.create(dir, sessionDir);
			seed.appendMessage({ role: "user", content: "seed", timestamp: Date.now() });
			seed.flushSync();
			const file = seed.getSessionFile()!;
			seed.dispose();

			const markerPath = join(dir, "ready");
			const child = spawn(process.execPath, ["--import", sourceResolverUrl, tornWriterPath, file, markerPath], {
				stdio: "ignore",
			});
			await waitForFile(markerPath);
			child.kill("SIGKILL");
			await waitForExit(child);

			// The complete record survives; the torn bytes are moved aside, leaving a clean file.
			const result = loadSessionFile(file);
			expect(result.entries.filter((entry) => entry.type === "message")).toHaveLength(1);
			expect(result.needsRewrite).toBe(true);
			expect(readFileSync(file, "utf8").endsWith("\n")).toBe(true);
			expect(readdirSync(sessionDir).filter((name) => name.includes(".torn-"))).toHaveLength(1);
		},
		30_000,
	);

	test.skipIf(process.platform === "win32")(
		"leaves a valid session after SIGKILL mid-rewrite",
		async () => {
			const dir = createTempDir();
			const sessionDir = join(dir, "sessions");
			const seed = SessionManager.create(dir, sessionDir);
			for (let i = 0; i < 20; i++) {
				seed.appendMessage({ role: "user", content: `seed-${i}`, timestamp: Date.now() });
			}
			seed.flushSync();
			const file = seed.getSessionFile()!;
			seed.dispose();

			const child = spawn(process.execPath, ["--import", sourceResolverUrl, rewriteWorkerPath, file, sessionDir], {
				stdio: "ignore",
			});
			// Let it rewrite for a while, then kill it during the rewrite loop.
			await new Promise((r) => setTimeout(r, 250));
			child.kill("SIGKILL");
			await waitForExit(child);

			// The atomic rewrite means the target is always a complete file: it reloads without a torn tail.
			const result = loadSessionFile(file);
			expect(result.deferredTornRepair).toBe(false);
			expect(result.needsRewrite).toBe(false);
			expect(result.entries.filter((entry) => entry.type === "message")).toHaveLength(20);
		},
		30_000,
	);

	test("recovers repeatedly across a 100-round crash loop", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		writeFileSync(file, HEADER);

		for (let round = 0; round < 100; round++) {
			// Each round simulates a crash mid-append: a complete record plus a torn tail.
			writeFileSync(file, `${readFileSync(file, "utf8")}${messageLine(`m${round}`)}{"type":"message","id":"torn`);
			const result = loadSessionFile(file);
			expect(result.needsRewrite || result.deferredTornRepair).toBe(true);
			// Recovery always leaves the file ending cleanly.
			expect(readFileSync(file, "utf8").endsWith("\n")).toBe(true);
		}

		// Every round's complete record survived all recoveries.
		expect(loadSessionFile(file).entries.filter((entry) => entry.type === "message")).toHaveLength(100);
	});
});
