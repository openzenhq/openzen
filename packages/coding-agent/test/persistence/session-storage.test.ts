import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import lockfile from "proper-lockfile";
import { afterEach, describe, expect, test } from "vitest";
import { SessionLockError, withSessionLockSync } from "../../src/core/session-lock.ts";
import {
	type SessionFileState,
	SessionSizeMismatchError,
	SessionStorage,
	type SessionStorageDeps,
} from "../../src/core/session-storage.ts";

const temporaryDirectories: string[] = [];

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-session-storage-"));
	temporaryDirectories.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function leftoverTemps(dir: string): string[] {
	return readdirSync(dir).filter((name) => name.endsWith(".tmp"));
}

describe("SessionStorage.append", () => {
	test("creates the file on the first write and grows it linearly", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		const storage = new SessionStorage(path);

		storage.append('{"type":"header"}\n');
		expect(readFileSync(path, "utf8")).toBe('{"type":"header"}\n');

		storage.append('{"type":"message"}\n');
		expect(readFileSync(path, "utf8")).toBe('{"type":"header"}\n{"type":"message"}\n');

		storage.append('{"type":"tool_result"}\n');
		expect(readFileSync(path, "utf8")).toBe('{"type":"header"}\n{"type":"message"}\n{"type":"tool_result"}\n');

		storage.close();
	});

	test("keeps the same file across appends without re-creating it", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		const storage = new SessionStorage(path);

		storage.append("a\n");
		const inodeAfterCreate = statSync(path).ino;
		storage.append("b\n");
		storage.append("c\n");
		const inodeAfterAppends = statSync(path).ino;

		expect(inodeAfterAppends).toBe(inodeAfterCreate);
		expect(readFileSync(path, "utf8")).toBe("a\nb\nc\n");
		storage.close();
	});

	test("rolls back a partial write on a pre-existing file and throws", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		writeFileSync(path, "HEADER\n", "utf8");
		const deps: Partial<SessionStorageDeps> = {
			write: (fd, bytes, position) => writeSync(fd, bytes, 0, Math.floor(bytes.length / 2), position),
		};
		const storage = new SessionStorage(path, deps);

		expect(() => storage.append("record\n")).toThrow(/Partial session append/);
		expect(readFileSync(path, "utf8")).toBe("HEADER\n");
	});

	test("deletes a file this process created when its first write fails", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		const deps: Partial<SessionStorageDeps> = {
			write: () => {
				throw new Error("disk full");
			},
		};
		const storage = new SessionStorage(path, deps);

		expect(() => storage.append("record\n")).toThrow("disk full");
		expect(existsSync(path)).toBe(false);
	});

	test("never deletes a pre-existing file when an append fails", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		writeFileSync(path, "HEADER\n", "utf8");
		const deps: Partial<SessionStorageDeps> = {
			write: () => {
				throw new Error("disk full");
			},
		};
		const storage = new SessionStorage(path, deps);

		expect(() => storage.append("record\n")).toThrow("disk full");
		expect(readFileSync(path, "utf8")).toBe("HEADER\n");
	});

	test("truncates bytes written before a thrown write and accepts the next append", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		writeFileSync(path, "HEADER\n", "utf8");
		let calls = 0;
		const deps: Partial<SessionStorageDeps> = {
			write: (fd, bytes, position) => {
				calls += 1;
				if (calls === 1) {
					writeSync(fd, bytes, 0, Math.floor(bytes.length / 2), position);
					throw new Error("simulated EIO after partial write");
				}
				return writeSync(fd, bytes, 0, bytes.length, position);
			},
		};
		const storage = new SessionStorage(path, deps);

		expect(() => storage.append('{"type":"message","id":"a"}\n')).toThrow("simulated EIO");
		// The partial bytes are removed, not left for the next append to concatenate onto.
		expect(readFileSync(path, "utf8")).toBe("HEADER\n");
		storage.append('{"type":"message","id":"b"}\n');
		expect(readFileSync(path, "utf8")).toBe('HEADER\n{"type":"message","id":"b"}\n');
		storage.close();
	});

	test("truncates a fully written record when the write throws afterward", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		writeFileSync(path, "HEADER\n", "utf8");
		let calls = 0;
		const deps: Partial<SessionStorageDeps> = {
			write: (fd, bytes, position) => {
				calls += 1;
				if (calls === 1) {
					writeSync(fd, bytes, 0, bytes.length, position);
					throw new Error("simulated EIO after write");
				}
				return writeSync(fd, bytes, 0, bytes.length, position);
			},
		};
		const storage = new SessionStorage(path, deps);

		expect(() => storage.append('{"type":"message","id":"a"}\n')).toThrow("simulated EIO");
		// The caller saw an error, so the unacknowledged record must not stay in the file.
		expect(readFileSync(path, "utf8")).toBe("HEADER\n");
		storage.append('{"type":"message","id":"b"}\n');
		expect(readFileSync(path, "utf8")).toBe('HEADER\n{"type":"message","id":"b"}\n');
		storage.close();
	});
});

describe("SessionStorage.rewrite", () => {
	test("publishes staged content over the target and leaves no temp behind", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		writeFileSync(path, "old\n", "utf8");
		const storage = new SessionStorage(path);

		storage.rewrite("new\n", statSync(path).size);
		expect(readFileSync(path, "utf8")).toBe("new\n");
		expect(leftoverTemps(dir)).toEqual([]);
		storage.close();
	});

	test("creates the target when it did not exist and expectedSize is 0", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		const storage = new SessionStorage(path);

		storage.rewrite('{"type":"header"}\n', 0);
		expect(readFileSync(path, "utf8")).toBe('{"type":"header"}\n');
		expect(leftoverTemps(dir)).toEqual([]);
		storage.close();
	});

	test("throws SessionSizeMismatchError and leaves the target untouched on a size mismatch", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		writeFileSync(path, "old\n", "utf8");
		const storage = new SessionStorage(path);

		expect(() => storage.rewrite("new\n", statSync(path).size + 1)).toThrow(SessionSizeMismatchError);
		expect(readFileSync(path, "utf8")).toBe("old\n");
		expect(leftoverTemps(dir)).toEqual([]);
	});

	test("removes the staged temp when the session lock cannot be acquired", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		writeFileSync(path, "old\n", "utf8");
		const storage = new SessionStorage(path);

		const release = lockfile.lockSync(path, { realpath: false });
		try {
			expect(() => storage.rewrite("new\n", statSync(path).size)).toThrow();
		} finally {
			release();
		}
		expect(readFileSync(path, "utf8")).toBe("old\n");
		expect(leftoverTemps(dir)).toEqual([]);

		// The retry succeeds once the other holder releases the lock.
		storage.rewrite("new\n", statSync(path).size);
		expect(readFileSync(path, "utf8")).toBe("new\n");
		expect(leftoverTemps(dir)).toEqual([]);
		storage.close();
	});

	test("rejects a same-size rewrite when the file changed and identity is unavailable", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		writeFileSync(path, "aaaa\n", "utf8");
		const state: SessionFileState = { size: 5, dev: 0, ino: 0, mtimeMs: 100 };
		const storage = new SessionStorage(path, {
			statState: () => state,
			hashFile: () => "actual-content-hash",
		});

		expect(() => storage.rewrite("bbbb\n", { ...state, hash: "expected-content-hash" })).toThrow(
			SessionSizeMismatchError,
		);
		// The divergent same-size writer is not silently overwritten.
		expect(readFileSync(path, "utf8")).toBe("aaaa\n");
		expect(leftoverTemps(dir)).toEqual([]);
	});

	test("accepts a same-size rewrite when the fallback content hash matches", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		writeFileSync(path, "aaaa\n", "utf8");
		const state: SessionFileState = { size: 5, dev: 0, ino: 0, mtimeMs: 100 };
		const storage = new SessionStorage(path, {
			statState: () => state,
			hashFile: () => "same-content-hash",
		});

		storage.rewrite("bbbb\n", { ...state, hash: "same-content-hash" });
		expect(readFileSync(path, "utf8")).toBe("bbbb\n");
		expect(leftoverTemps(dir)).toEqual([]);
	});

	test("removes the staged temp when the rename fails", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		writeFileSync(path, "old\n", "utf8");
		const deps: Partial<SessionStorageDeps> = {
			replace: () => {
				throw new Error("rename failed");
			},
		};
		const storage = new SessionStorage(path, deps);

		expect(() => storage.rewrite("new\n", statSync(path).size)).toThrow("rename failed");
		expect(readFileSync(path, "utf8")).toBe("old\n");
		expect(leftoverTemps(dir)).toEqual([]);
	});
});

describe("withSessionLockSync", () => {
	test("wraps acquisition failures and leaves callback errors unchanged", () => {
		const dir = createTempDir();
		const path = join(dir, "session.jsonl");
		writeFileSync(path, "seed\n", "utf8");

		const release = lockfile.lockSync(path, { realpath: false });
		let acquisitionError: unknown;
		try {
			try {
				withSessionLockSync(path, () => "unreachable");
			} catch (error) {
				acquisitionError = error;
			}
		} finally {
			release();
		}
		expect(acquisitionError).toBeInstanceOf(SessionLockError);
		expect((acquisitionError as SessionLockError).path).toBe(path);

		let callbackError: unknown;
		try {
			withSessionLockSync(path, () => {
				throw new Error("callback failed");
			});
		} catch (error) {
			callbackError = error;
		}
		expect(callbackError).toBeInstanceOf(Error);
		expect(callbackError).not.toBeInstanceOf(SessionLockError);
	});

	// Creating symlinks on Windows needs a privilege the test host may not grant; POSIX CI covers it.
	test.skipIf(process.platform === "win32")("locks the real target of a symlinked path", () => {
		const dir = createTempDir();
		const target = join(dir, "target.jsonl");
		const alias = join(dir, "alias.jsonl");
		writeFileSync(target, "seed\n", "utf8");
		symlinkSync(target, alias);
		const release = lockfile.lockSync(target, { realpath: false });
		try {
			expect(() => withSessionLockSync(alias, () => "unreachable", { maxWaitMs: 0 })).toThrow(SessionLockError);
		} finally {
			release();
		}
	});
});
