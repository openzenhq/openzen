import { mkdtempSync, readdirSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

// Fail only the rollback truncate; the repair's later truncate must succeed.
const fsProbe = vi.hoisted(() => ({ failNextTruncate: false }));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		ftruncateSync: (...args: Parameters<typeof actual.ftruncateSync>) => {
			if (fsProbe.failNextTruncate) {
				fsProbe.failNextTruncate = false;
				const error = new Error("simulated EIO truncate") as NodeJS.ErrnoException;
				error.code = "EIO";
				throw error;
			}
			return actual.ftruncateSync(...args);
		},
	};
});

import { loadSessionFile } from "../../src/core/session-loader.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { userMsg } from "../utilities.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
	fsProbe.failNextTruncate = false;
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("session append repair", () => {
	test("repairs a partial tail when the rollback truncate fails", () => {
		const dir = mkdtempSync(join(tmpdir(), "openzen-append-repair-"));
		temporaryDirectories.push(dir);
		const sessionDir = join(dir, "sessions");
		let failWrite = false;
		const session = SessionManager.create(dir, sessionDir, undefined, {
			write: (fd, bytes, position) => {
				if (failWrite) {
					writeSync(fd, bytes, 0, Math.floor(bytes.length / 2), position);
					throw new Error("simulated EIO after partial write");
				}
				return writeSync(fd, bytes, 0, bytes.length, position);
			},
		});

		session.appendMessage(userMsg("first"));
		const file = session.getSessionFile()!;
		failWrite = true;
		fsProbe.failNextTruncate = true;
		expect(() => session.appendMessage(userMsg("lost"))).toThrow("simulated EIO");
		failWrite = false;

		// The rollback truncate failed, so the manager must repair the partial tail before writing.
		session.appendMessage(userMsg("third"));

		const result = loadSessionFile(file);
		const contents = result.entries
			.filter(
				(entry) =>
					entry.type === "message" && entry.message.role === "user" && typeof entry.message.content === "string",
			)
			.map((entry) => (entry as unknown as { message: { content: string } }).message.content);
		expect(contents).toEqual(["first", "third"]);
		expect(result.malformedRecords).toBe(0);
		expect(readdirSync(sessionDir).filter((name) => name.includes(".torn-"))).toHaveLength(1);
	});
});
