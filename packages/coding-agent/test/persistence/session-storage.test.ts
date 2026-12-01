import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { SessionSizeMismatchError, SessionStorage, type SessionStorageDeps } from "../../src/core/session-storage.ts";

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

	test("keeps the open descriptor across appends without re-creating the file", () => {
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
