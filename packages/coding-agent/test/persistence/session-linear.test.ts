import { mkdtempSync, readdirSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { SessionManager } from "../../src/core/session-manager.ts";
import { replaceFileAtomicallySync } from "../../src/utils/atomic-file.ts";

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
		let writtenBytes = 0;
		let replaceCalls = 0;
		const session = SessionManager.create(dir, sessionDir, undefined, {
			write: (fd, bytes, position) => {
				const written = writeSync(fd, bytes, 0, bytes.length, position);
				writtenBytes += written;
				return written;
			},
			replace: (tempPath, targetPath) => {
				replaceCalls += 1;
				replaceFileAtomicallySync(tempPath, targetPath);
			},
		});
		const file = session.getSessionFile()!;

		for (let i = 0; i < 1000; i++) {
			session.appendMessage({ role: "user", content: `msg-${i}`, timestamp: Date.now() });
		}

		// getEntries returns the tree entries (the header is metadata, not part of the tree).
		expect(session.getEntries()).toHaveLength(1000);

		// Appends write each record once: total bytes equal the final file size, and no rewrite runs.
		expect(replaceCalls).toBe(0);
		expect(writtenBytes).toBe(statSync(file).size);

		// Appends never rewrite: no staged temp files are left in the session directory.
		expect(readdirSync(sessionDir).filter((name) => name.endsWith(".tmp"))).toEqual([]);

		// Every record survives a reload.
		const reopened = SessionManager.open(file, sessionDir);
		const messages = reopened.getEntries().filter((entry) => entry.type === "message");
		expect(messages).toHaveLength(1000);
		expect(reopened.getMalformedRecords()).toBe(0);
	});

	// Windows inode numbers are not a reliable identity signal; the write-byte assertion above covers
	// linearity on every platform.
	test.skipIf(process.platform === "win32")("keeps the same inode across many appends", () => {
		const dir = createTempDir();
		const sessionDir = join(dir, "sessions");
		const session = SessionManager.create(dir, sessionDir);
		const file = session.getSessionFile()!;

		// The file is created lazily on the first conversation entry.
		session.appendMessage({ role: "user", content: "seed", timestamp: Date.now() });
		const inodeAfterCreate = statSync(file).ino;
		for (let i = 0; i < 500; i++) {
			session.appendMessage({ role: "user", content: `msg-${i}`, timestamp: Date.now() });
		}

		// Appends do not rewrite, so the file identity (inode) is stable.
		expect(statSync(file).ino).toBe(inodeAfterCreate);
	});
});
