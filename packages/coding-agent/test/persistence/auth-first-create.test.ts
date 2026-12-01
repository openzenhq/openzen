import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";

// Simulate a stale existence check without waiting for the real cross-process race.
const fsProbe = vi.hoisted(() => ({ liePath: "", lieOnce: false }));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		existsSync: (path: Parameters<typeof actual.existsSync>[0]) => {
			if (fsProbe.lieOnce && path === fsProbe.liePath) {
				fsProbe.lieOnce = false;
				return false;
			}
			return actual.existsSync(path);
		},
	};
});

import { FileAuthStorageBackend } from "../../src/core/auth-storage.ts";

const sourceResolverUrl = pathToFileURL(resolve(__dirname, "../../src/experimental/source-resolver.ts")).href;
const workerPath = resolve(__dirname, "fixtures/auth-first-create-worker.ts");
const temporaryDirectories: string[] = [];
const runningChildren: ChildProcess[] = [];

afterEach(() => {
	fsProbe.lieOnce = false;
	for (const child of runningChildren.splice(0)) {
		if (child.exitCode === null) child.kill();
	}
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

async function waitForMarker(path: string, timeoutMs = 15_000): Promise<void> {
	const started = Date.now();
	while (!existsSync(path)) {
		if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${path}`);
		await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
	}
}

function waitForExit(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null) return Promise.resolve();
	return new Promise((resolvePromise) => child.once("close", () => resolvePromise()));
}

function createTempDir(): { dir: string; authPath: string; barrierDir: string } {
	const dir = mkdtempSync(join(tmpdir(), "openzen-auth-first-create-"));
	temporaryDirectories.push(dir);
	const barrierDir = join(dir, "barrier");
	mkdirSync(barrierDir, { recursive: true });
	return { dir, authPath: join(dir, "auth.json"), barrierDir };
}

describe("auth first creation", () => {
	test("does not overwrite credentials when the existence check is stale", () => {
		const { authPath } = createTempDir();
		const credentials = { anthropic: { type: "api_key", key: "stored" } };
		writeFileSync(authPath, JSON.stringify(credentials));
		fsProbe.liePath = authPath;
		fsProbe.lieOnce = true;

		const backend = new FileAuthStorageBackend(authPath);
		try {
			backend.withLock((current) => ({ result: current }));
		} finally {
			fsProbe.lieOnce = false;
		}

		expect(JSON.parse(readFileSync(authPath, "utf8"))).toEqual(credentials);
	});

	test("two processes creating a missing file keep both credentials", async () => {
		const { authPath, barrierDir } = createTempDir();
		const spawnWorker = (provider: string, key: string): ChildProcess => {
			const child = spawn(
				process.execPath,
				["--import", sourceResolverUrl, workerPath, authPath, provider, key, barrierDir],
				{ stdio: ["ignore", "ignore", "pipe"] },
			);
			runningChildren.push(child);
			return child;
		};
		const a = spawnWorker("anthropic", "anthropic-key");
		const b = spawnWorker("openai", "openai-key");
		await waitForMarker(join(barrierDir, "ready-anthropic"));
		await waitForMarker(join(barrierDir, "ready-openai"));
		writeFileSync(join(barrierDir, "go"), "");
		await Promise.all([waitForExit(a), waitForExit(b)]);

		expect(readFileSync(join(barrierDir, "result-anthropic"), "utf8")).toBe("ok");
		expect(readFileSync(join(barrierDir, "result-openai"), "utf8")).toBe("ok");
		expect(JSON.parse(readFileSync(authPath, "utf8"))).toEqual({
			anthropic: { type: "api_key", key: "anthropic-key" },
			openai: { type: "api_key", key: "openai-key" },
		});
	});
});
