import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { loadEntriesFromFile, type SessionHeader, SessionManager } from "../../src/core/session-manager.ts";
import { readSessionFileRoles, userMsg } from "../utilities.ts";

const temporaryDirectories: string[] = [];

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-session-conflict-"));
	temporaryDirectories.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("SessionManager rewrite conflict recovery", () => {
	test("adopts a concurrent writer's entries as a side branch", () => {
		const dir = createTempDir();
		const sessionDir = join(dir, "sessions");
		const a = SessionManager.create(dir, sessionDir);
		a.appendMessage(userMsg("from a"));

		const file = a.getSessionFile()!;

		// A concurrent process opens the same file and appends its own message.
		const b = SessionManager.open(file, sessionDir);
		b.appendMessage(userMsg("from b"));

		// A appends again through its still-open descriptor, then rewrites. A's size-at-load does
		// not include B's entry, so the rewrite conflicts and must adopt it rather than drop it.
		a.appendMessage(userMsg("from a again"));
		a.rewriteSessionFile();

		// Both writers' entries survive, and the file remains a valid, reopenable session.
		expect(readSessionFileRoles(file)).toEqual(["session", "user", "user", "user"]);
		const reopened = SessionManager.open(file, sessionDir);
		expect(reopened.getEntries()).toHaveLength(3);
	});

	test("moves to a sibling file with continuationOf after three conflicts", () => {
		const dir = createTempDir();
		const sessionDir = join(dir, "sessions");
		const seed = SessionManager.create(dir, sessionDir);
		seed.appendMessage(userMsg("seed"));

		const file = seed.getSessionFile()!;
		const originalContent = readFileSync(file, "utf8");

		// Reopen with a statSize that always reports growth for the original path, simulating a
		// concurrent writer that appends faster than the rewrite can adopt. The sibling path still
		// reports its real (absent) size so the sibling write succeeds.
		let reportedSize = statSync(file).size;
		const session = SessionManager.open(file, sessionDir, undefined, {
			statSize: (path) => {
				if (path === file) {
					reportedSize += 1;
					return reportedSize;
				}
				return existsSync(path) ? statSync(path).size : 0;
			},
		});

		session.rewriteSessionFile();

		const siblingFile = session.getSessionFile()!;
		expect(siblingFile).not.toBe(file);
		const siblingHeader = loadEntriesFromFile(siblingFile).find((entry) => entry.type === "session") as
			| SessionHeader
			| undefined;
		expect(siblingHeader?.continuationOf).toBe(file);
		// The original file is left untouched, so the concurrent writer's entries are not lost.
		expect(readFileSync(file, "utf8")).toBe(originalContent);
	});
});
