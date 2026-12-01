import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Fail the atomic publish only when a test asks for it; every other write goes to the real module.
const atomicProbe = vi.hoisted(() => ({ failPublish: false }));

vi.mock("../../src/utils/atomic-file.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../src/utils/atomic-file.ts")>();
	return {
		...actual,
		writeFileAtomicallySync: (
			path: string,
			content: string | Uint8Array,
			options?: Parameters<typeof actual.writeFileAtomicallySync>[2],
		) => {
			if (atomicProbe.failPublish) {
				const error = new Error("EPERM: operation not permitted, rename") as NodeJS.ErrnoException;
				error.code = "EPERM";
				throw error;
			}
			return actual.writeFileAtomicallySync(path, content, options);
		},
	};
});

import { AuthStorage, FileAuthStorageBackend } from "../../src/core/auth-storage.ts";
import { ProjectTrustStore } from "../../src/core/trust-manager.ts";

let tempDir: string;
let authPath: string;
let agentDir: string;

beforeEach(() => {
	tempDir = mkdtempSync(join(tmpdir(), "openzen-private-state-atomic-"));
	agentDir = join(tempDir, "agent");
	mkdirSync(agentDir, { recursive: true });
	authPath = join(agentDir, "auth.json");
});

afterEach(() => {
	atomicProbe.failPublish = false;
	rmSync(tempDir, { recursive: true, force: true });
});

function tempSiblings(path: string): string[] {
	const dir = path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));
	return readdirSync(dir).filter((name) => name.endsWith(".tmp"));
}

describe("auth.json atomic writes", () => {
	test("persists the merged credential without leaving a temp", async () => {
		const storage = AuthStorage.fromStorage(new FileAuthStorageBackend(authPath));
		await storage.modify("anthropic", async () => ({ type: "api_key", key: "secret" }));

		const saved = JSON.parse(readFileSync(authPath, "utf8")) as Record<string, unknown>;
		expect(saved).toEqual({ anthropic: { type: "api_key", key: "secret" } });
		expect(tempSiblings(authPath)).toEqual([]);
		if (process.platform !== "win32") {
			expect(statSync(authPath).mode & 0o777).toBe(0o600);
		}
	});

	test("leaves the previous file intact when the sync publish fails", () => {
		const previous = `${JSON.stringify({ anthropic: { type: "api_key", key: "old" } }, null, 2)}\n`;
		writeFileSync(authPath, previous);
		const backend = new FileAuthStorageBackend(authPath);
		atomicProbe.failPublish = true;

		expect(() => backend.withLock(() => ({ result: undefined, next: '{"anthropic":{}}' }))).toThrow(
			"operation not permitted",
		);
		expect(readFileSync(authPath, "utf8")).toBe(previous);
		expect(tempSiblings(authPath)).toEqual([]);
	});

	test("leaves the previous file intact when the refresh publish fails", async () => {
		const previous = `${JSON.stringify({ anthropic: { type: "api_key", key: "old" } }, null, 2)}\n`;
		writeFileSync(authPath, previous);
		const storage = AuthStorage.fromStorage(new FileAuthStorageBackend(authPath));
		atomicProbe.failPublish = true;

		await expect(storage.modify("anthropic", async () => ({ type: "api_key", key: "new" }))).rejects.toThrow(
			"operation not permitted",
		);
		expect(readFileSync(authPath, "utf8")).toBe(previous);
		expect(tempSiblings(authPath)).toEqual([]);
	});
});

describe("trust.json atomic writes", () => {
	test("persists the sorted decisions without leaving a temp", () => {
		const store = new ProjectTrustStore(agentDir);
		store.set(join(tempDir, "project"), true);

		const trustPath = join(agentDir, "trust.json");
		expect(JSON.parse(readFileSync(trustPath, "utf8"))).toEqual({ [join(tempDir, "project")]: true });
		expect(tempSiblings(trustPath)).toEqual([]);
	});

	test("leaves the previous file intact when the publish fails", () => {
		const store = new ProjectTrustStore(agentDir);
		store.set(join(tempDir, "project"), true);
		const trustPath = join(agentDir, "trust.json");
		const previous = readFileSync(trustPath, "utf8");
		atomicProbe.failPublish = true;

		expect(() => store.set(join(tempDir, "other"), true)).toThrow("operation not permitted");
		expect(readFileSync(trustPath, "utf8")).toBe(previous);
		expect(tempSiblings(trustPath)).toEqual([]);
	});
});

// Creation is an exclusive `wx` write (not a rename) so it cannot overwrite concurrent credentials.
test("the auth file is created exclusively with owner-only mode and no temp", () => {
	const backend = new FileAuthStorageBackend(authPath);
	expect(existsSync(authPath)).toBe(false);
	backend.withLock(() => ({ result: undefined }));
	expect(readFileSync(authPath, "utf8")).toBe("{}");
	expect(tempSiblings(authPath)).toEqual([]);
	if (process.platform !== "win32") {
		expect(statSync(authPath).mode & 0o777).toBe(0o600);
	}
});
