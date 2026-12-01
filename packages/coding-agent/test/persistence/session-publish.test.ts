import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { loadEntriesFromFile, SessionManager, type SessionMessageEntry } from "../../src/core/session-manager.ts";
import { userMsg } from "../utilities.ts";

const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../../src/experimental/source-resolver.ts")).href;
const workerPath = resolve(__dirname, "fixtures/session-publish-worker.ts");
const TORN_HEADER = '{"type":"session","version":3,"id":"torn","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n';
const temporaryDirectories: string[] = [];
const runningChildren: ChildProcess[] = [];

afterEach(() => {
	for (const child of runningChildren.splice(0)) {
		if (child.exitCode === null) child.kill();
	}
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

interface SessionFixture {
	root: string;
	sessionDir: string;
	barrierDir: string;
	file: string;
}

function createSessionFixture(): SessionFixture {
	const root = mkdtempSync(join(tmpdir(), "openzen-session-publish-"));
	temporaryDirectories.push(root);
	const sessionDir = join(root, "sessions");
	const barrierDir = join(root, "barrier");
	mkdirSync(barrierDir, { recursive: true });
	const seed = SessionManager.create(root, sessionDir);
	seed.appendMessage(userMsg("seed"));
	seed.dispose();
	return { root, sessionDir, barrierDir, file: seed.getSessionFile()! };
}

function spawnWorker(role: string, fixture: SessionFixture): ChildProcess {
	const child = spawn(
		process.execPath,
		["--import", sourceResolverUrl, workerPath, role, fixture.file, fixture.sessionDir, fixture.barrierDir],
		{ stdio: ["ignore", "ignore", "pipe"] },
	);
	runningChildren.push(child);
	return child;
}

async function waitForMarker(path: string, timeoutMs = 15_000): Promise<void> {
	const started = Date.now();
	while (!existsSync(path)) {
		if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${path}`);
		await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
	}
}

function readMarker(path: string): string {
	return readFileSync(path, "utf8");
}

function waitForExit(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null) return Promise.resolve();
	return new Promise((resolvePromise) => child.once("close", () => resolvePromise()));
}

function messageContents(file: string): string[] {
	return loadEntriesFromFile(file)
		.filter(
			(entry): entry is SessionMessageEntry =>
				entry.type === "message" && entry.message.role === "user" && typeof entry.message.content === "string",
		)
		.map((entry) => {
			const content = (entry as unknown as { message: { content?: unknown } }).message.content;
			return typeof content === "string" ? content : "";
		});
}

function startPathPoller(file: string): { stop(): Promise<boolean> } {
	let absent = false;
	let stopped = false;
	const loop = (async () => {
		while (!stopped) {
			if (!existsSync(file)) absent = true;
			await new Promise((resolvePromise) => setTimeout(resolvePromise, 1));
		}
	})();
	return {
		async stop() {
			stopped = true;
			await loop;
			return absent;
		},
	};
}

describe("session publish under concurrent writers", () => {
	test("a conflicting rewrite keeps the target path present and lets a concurrent append succeed", async () => {
		const fixture = createSessionFixture();
		const a = spawnWorker("a", fixture);
		const b = spawnWorker("b", fixture);
		await waitForMarker(join(fixture.barrierDir, "ready-a"));
		await waitForMarker(join(fixture.barrierDir, "ready-b"));
		const poller = startPathPoller(fixture.file);
		writeFileSync(join(fixture.barrierDir, "go"), "");

		await waitForMarker(join(fixture.barrierDir, "a-result"));
		await waitForMarker(join(fixture.barrierDir, "b-result"));
		const absent = await poller.stop();
		await Promise.all([waitForExit(a), waitForExit(b)]);

		const aResult = readMarker(join(fixture.barrierDir, "a-result"));
		const bResult = readMarker(join(fixture.barrierDir, "b-result"));
		const [aStatus, aMs] = aResult.split(/\s+/);
		expect(aStatus).toBe("ok");
		expect(Number(aMs)).toBeLessThan(1_500);
		expect(bResult).toBe("ok");
		expect(absent).toBe(false);
		expect(existsSync(fixture.file)).toBe(true);
		expect(readdirSync(fixture.sessionDir).filter((name) => name.includes(".bak"))).toEqual([]);
		expect(messageContents(fixture.file)).toEqual(
			expect.arrayContaining(["seed", "a-before", "b-before", "b-first", "b-second"]),
		);
	}, 60_000);

	test("an append waits out a slow publish instead of failing at the old lock budget", async () => {
		const fixture = createSessionFixture();
		const a = spawnWorker("a-slow", fixture);
		const b = spawnWorker("b-slow", fixture);
		await waitForMarker(join(fixture.barrierDir, "ready-slow"));
		await waitForMarker(join(fixture.barrierDir, "ready-b"));
		writeFileSync(join(fixture.barrierDir, "go"), "");
		await waitForMarker(join(fixture.barrierDir, "a-in-replace"));
		await waitForMarker(join(fixture.barrierDir, "b-result"));
		await waitForMarker(join(fixture.barrierDir, "slow-result"));
		await Promise.all([waitForExit(a), waitForExit(b)]);

		const slowResult = readMarker(join(fixture.barrierDir, "slow-result"));
		const [slowStatus, slowMs] = slowResult.split(/\s+/);
		expect(slowStatus).toBe("ok");
		expect(Number(slowMs)).toBeGreaterThanOrEqual(400);
		expect(readMarker(join(fixture.barrierDir, "b-result"))).toBe("ok");
		expect(messageContents(fixture.file)).toEqual(expect.arrayContaining(["seed", "b-during-slow"]));
	}, 30_000);

	test.skipIf(process.platform !== "win32")(
		"opens a repaired session when an external descriptor blocks the canonical rewrite",
		async () => {
			const fixture = createSessionFixture();
			// Replace the clean seed with a torn tail; the loader repairs it before the canonical rewrite.
			writeFileSync(fixture.file, `${TORN_HEADER}{"type":"message"`);
			const holder = spawnWorker("holder", fixture);
			await waitForMarker(join(fixture.barrierDir, "holder-ready"));

			// Opening must succeed even though the canonical rewrite cannot rename over the held file.
			const session = SessionManager.open(fixture.file, fixture.sessionDir);
			expect(session.hasPendingCanonicalRewrite()).toBe(true);
			const warnings: string[] = [];
			session.setWarningHandler((message) => warnings.push(message));
			expect(warnings.some((message) => message.includes("canonical rewrite"))).toBe(true);
			expect(readFileSync(fixture.file, "utf8")).toBe(TORN_HEADER);

			writeFileSync(join(fixture.barrierDir, "close-holder"), "");
			await waitForMarker(join(fixture.barrierDir, "holder-closed"));
			await waitForExit(holder);
			session.rewriteSessionFile();
			expect(session.hasPendingCanonicalRewrite()).toBe(false);
			session.dispose();
		},
		30_000,
	);

	test.skipIf(process.platform !== "win32")(
		"a foreign idle descriptor fails the publish cleanly and leaves the old target intact",
		async () => {
			const fixture = createSessionFixture();
			const holder = spawnWorker("holder", fixture);
			const a = spawnWorker("a-foreign", fixture);
			await waitForMarker(join(fixture.barrierDir, "ready-a"));
			await waitForMarker(join(fixture.barrierDir, "holder-ready"));
			const before = readMarker(fixture.file);
			const poller = startPathPoller(fixture.file);
			writeFileSync(join(fixture.barrierDir, "go"), "");

			await waitForMarker(join(fixture.barrierDir, "a-result"));
			const first = readMarker(join(fixture.barrierDir, "a-result"));
			const absentDuringFirst = await poller.stop();
			const [status, ms] = first.split(/\s+/);
			expect(status).toBe("error");
			expect(Number(ms)).toBeLessThan(1_000);
			expect(absentDuringFirst).toBe(false);
			expect(existsSync(fixture.file)).toBe(true);
			expect(readMarker(fixture.file)).toBe(before);
			expect(readdirSync(fixture.sessionDir).filter((name) => name.includes(".bak"))).toEqual([]);

			writeFileSync(join(fixture.barrierDir, "close-holder"), "");
			await waitForMarker(join(fixture.barrierDir, "holder-closed"));
			await waitForExit(holder);
			writeFileSync(join(fixture.barrierDir, "retry-go"), "");
			await waitForMarker(join(fixture.barrierDir, "a-retry"));
			await waitForExit(a);
			expect(readMarker(join(fixture.barrierDir, "a-retry")).split(/\s+/)[0]).toBe("ok");
			expect(messageContents(fixture.file)).toContain("a-before");
		},
		60_000,
	);
});
