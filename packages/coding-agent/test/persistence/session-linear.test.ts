import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { SessionManager } from "../../src/core/session-manager.ts";

const temporaryDirectories: string[] = [];

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-session-linear-"));
	temporaryDirectories.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("session append linearity", () => {
	test("appends 1000 entries without rewriting the file", () => {
		const dir = createTempDir();
		const sessionDir = join(dir, "sessions");
		const session = SessionManager.create(dir, sessionDir);
		const file = session.getSessionFile()!;

		for (let i = 0; i < 1000; i++) {
			session.appendMessage({ role: "user", content: `msg-${i}`, timestamp: Date.now() });
		}

		// getEntries returns the tree entries (the header is metadata, not part of the tree).
		expect(session.getEntries()).toHaveLength(1000);

		// Appends never rewrite: no staged temp files are left in the session directory.
		expect(readdirSync(sessionDir).filter((name) => name.endsWith(".tmp"))).toEqual([]);

		// Every record survives a reload.
		const reopened = SessionManager.open(file, sessionDir);
		const messages = reopened.getEntries().filter((entry) => entry.type === "message");
		expect(messages).toHaveLength(1000);
		expect(reopened.getMalformedRecords()).toBe(0);
	});

	test.skipIf(process.platform === "win32")("keeps the same inode across many appends", () => {
		const dir = createTempDir();
		const sessionDir = join(dir, "sessions");
		const session = SessionManager.create(dir, sessionDir);
		const file = session.getSessionFile()!;

		const inodeAfterCreate = statSync(file).ino;
		for (let i = 0; i < 500; i++) {
			session.appendMessage({ role: "user", content: `msg-${i}`, timestamp: Date.now() });
		}

		// Appends do not rewrite, so the file identity (inode) is stable.
		expect(statSync(file).ino).toBe(inodeAfterCreate);
	});
});
