import { describe, expect, test } from "vitest";
import { type SameFileDeps, sameFile } from "../../src/core/session-storage.ts";

function identity(partial: Partial<{ dev: number; ino: number; size: number; mtimeMs: number }> = {}) {
	return { dev: 1, ino: 2, size: 10, mtimeMs: 1000, ...partial };
}

function deps(overrides: Partial<SameFileDeps>): SameFileDeps {
	return {
		isWindows: false,
		fstat: () => identity(),
		stat: () => identity(),
		...overrides,
	};
}

describe("sameFile", () => {
	test("POSIX compares device and inode", () => {
		expect(sameFile(3, "/session.jsonl", deps({}))).toEqual({ same: true, usedFallback: false });
	});

	test("POSIX reports a different inode as not same", () => {
		const result = sameFile(3, "/session.jsonl", deps({ stat: () => identity({ ino: 3 }) }));
		expect(result).toEqual({ same: false, usedFallback: false });
	});

	test("POSIX reports a different device as not same", () => {
		const result = sameFile(3, "/session.jsonl", deps({ stat: () => identity({ dev: 2 }) }));
		expect(result).toEqual({ same: false, usedFallback: false });
	});

	test("Windows uses device and inode when both expose a non-zero file id", () => {
		const result = sameFile(3, "/session.jsonl", deps({ isWindows: true }));
		expect(result).toEqual({ same: true, usedFallback: false });
	});

	test("Windows falls back to size and mtime when the inode is unavailable", () => {
		const result = sameFile(
			3,
			"/session.jsonl",
			deps({ isWindows: true, fstat: () => identity({ dev: 0, ino: 0 }), stat: () => identity({ dev: 0, ino: 0 }) }),
		);
		expect(result).toEqual({ same: true, usedFallback: true });
	});

	test("Windows fallback reports a size mismatch as not same", () => {
		const result = sameFile(
			3,
			"/session.jsonl",
			deps({
				isWindows: true,
				fstat: () => identity({ dev: 0, ino: 0, size: 10 }),
				stat: () => identity({ dev: 0, ino: 0, size: 20 }),
			}),
		);
		expect(result).toEqual({ same: false, usedFallback: true });
	});

	test("Windows fallback reports an mtime mismatch as not same", () => {
		const result = sameFile(
			3,
			"/session.jsonl",
			deps({
				isWindows: true,
				fstat: () => identity({ dev: 0, ino: 0, mtimeMs: 1000 }),
				stat: () => identity({ dev: 0, ino: 0, mtimeMs: 2000 }),
			}),
		);
		expect(result).toEqual({ same: false, usedFallback: true });
	});
});
