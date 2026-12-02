import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import lockfile from "proper-lockfile";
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
	test("leaves a loadable session after SIGKILL during appends", async () => {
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
		// Let the worker append for a while, then kill it at an arbitrary point.
		await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
		child.kill("SIGKILL");
		await waitForExit(child);

		const result = loadSessionFile(file);
		const messageContents = result.entries
			.filter(
				(entry) =>
					entry.type === "message" && entry.message.role === "user" && typeof entry.message.content === "string",
			)
			.map((entry) => (entry as unknown as { message: { content: string } }).message.content);
		// The seed survived; any additional entries are complete records, never a parsed partial line.
		expect(messageContents).toContain("seed");
		expect(messageContents.every((content) => content === "seed" || content.startsWith("w-"))).toBe(true);
		const tornFiles = (): string[] => readdirSync(sessionDir).filter((name) => name.includes(".torn-"));
		if (readFileSync(file, "utf8").endsWith("\n")) {
			expect(result.deferredTornRepair).toBe(false);
			if (result.needsRewrite) expect(tornFiles()).toHaveLength(1);
			return;
		}
		// The killed child can still hold a fresh lock. The loader defers the repair by contract;
		// drop the dead holder's lock and prove the next load repairs the tail without losing records.
		expect(result.deferredTornRepair).toBe(true);
		expect(result.needsRewrite).toBe(false);
		rmSync(`${file}.lock`, { recursive: true, force: true });
		const repaired = loadSessionFile(file);
		expect(repaired.deferredTornRepair).toBe(false);
		expect(readFileSync(file, "utf8").endsWith("\n")).toBe(true);
		if (repaired.needsRewrite) expect(tornFiles()).toHaveLength(1);
		const repairedContents = repaired.entries
			.filter(
				(entry) =>
					entry.type === "message" && entry.message.role === "user" && typeof entry.message.content === "string",
			)
			.map((entry) => (entry as unknown as { message: { content: string } }).message.content);
		expect(repairedContents).toContain("seed");
		expect(repairedContents.every((content) => content === "seed" || content.startsWith("w-"))).toBe(true);
	}, 30_000);

	test("defers a torn-tail repair while the session lock is held, then repairs", () => {
		const dir = createTempDir();
		const file = join(dir, "session.jsonl");
		writeFileSync(file, `${HEADER}${messageLine("kept")}{"type":"message","id":"torn`);
		const release = lockfile.lockSync(file, { realpath: false });
		try {
			const deferred = loadSessionFile(file);
			expect(deferred.deferredTornRepair).toBe(true);
			expect(readFileSync(file, "utf8").endsWith("\n")).toBe(false);
		} finally {
			release();
		}

		const repaired = loadSessionFile(file);
		expect(repaired.deferredTornRepair).toBe(false);
		expect(readFileSync(file, "utf8").endsWith("\n")).toBe(true);
		expect(repaired.entries.filter((entry) => entry.type === "message")).toHaveLength(1);
	});

	test("leaves a valid session after SIGKILL during rewrites", async () => {
		const dir = createTempDir();
		const sessionDir = join(dir, "sessions");
		const seed = SessionManager.create(dir, sessionDir);
		for (let i = 0; i < 20; i++) {
			seed.appendMessage({ role: "user", content: `seed-${i}`, timestamp: Date.now() });
		}
		seed.flushSync();
		const file = seed.getSessionFile()!;
		seed.dispose();

		const markerPath = join(dir, "rewrite-ready");
		const child = spawn(process.execPath, ["--import", sourceResolverUrl, rewriteWorkerPath, file, markerPath], {
			stdio: "ignore",
		});
		await waitForFile(markerPath);
		// The worker has completed at least one rewrite; kill it during a later one.
		await new Promise((r) => setTimeout(r, 250));
		child.kill("SIGKILL");
		await waitForExit(child);

		// The atomic rewrite means the target is always a complete old or new file, never a torn tail.
		expect(existsSync(file)).toBe(true);
		const result = loadSessionFile(file);
		expect(result.deferredTornRepair).toBe(false);
		expect(result.needsRewrite).toBe(false);
		const contents = result.entries
			.filter(
				(entry) =>
					entry.type === "message" && entry.message.role === "user" && typeof entry.message.content === "string",
			)
			.map((entry) => (entry as unknown as { message: { content: string } }).message.content);
		expect(contents).toHaveLength(20);
		const isSeed = contents.every((content, index) => content === `seed-${index}`);
		const iteration = /^loop-(\d+)-0$/.exec(contents[0] ?? "")?.[1];
		const isRewrite =
			iteration !== undefined && contents.every((content, index) => content === `loop-${iteration}-${index}`);
		expect(isSeed || isRewrite).toBe(true);
	}, 30_000);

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
