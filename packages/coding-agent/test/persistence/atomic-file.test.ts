import {
	existsSync,
	lstatSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
	PRIVATE_FILE_MODE,
	replaceFileAtomically,
	replaceFileAtomicallySync,
	writeFileAtomically,
	writeFileAtomicallySync,
} from "../../src/utils/atomic-file.ts";

const temporaryDirectories: string[] = [];

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-atomic-"));
	temporaryDirectories.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function makeError(code: string): NodeJS.ErrnoException {
	return Object.assign(new Error(`${code}: simulated`), { code });
}

describe("writeFileAtomically", () => {
	// POSIX permission bits; Windows has different chmod/ACL semantics.
	test.skipIf(process.platform === "win32")("writes a new file with the private mode by default", async () => {
		const dir = createTempDir();
		const path = join(dir, "auth.json");

		await writeFileAtomically(path, "secret");

		expect(readFileSync(path, "utf8")).toBe("secret");
		expect(statSync(path).mode & 0o777).toBe(PRIVATE_FILE_MODE);
	});

	test.skipIf(process.platform === "win32")("writes a new file with an explicit mode", async () => {
		const dir = createTempDir();
		const path = join(dir, "file.txt");

		await writeFileAtomically(path, "content", { mode: 0o640 });

		expect(statSync(path).mode & 0o777).toBe(0o640);
	});

	test.skipIf(process.platform === "win32")("preserves the existing mode when requested", async () => {
		const dir = createTempDir();
		const path = join(dir, "file.txt");
		await writeFileAtomically(path, "old", { mode: 0o640 });

		await writeFileAtomically(path, "new", { preserveExistingMode: true });

		expect(readFileSync(path, "utf8")).toBe("new");
		expect(statSync(path).mode & 0o777).toBe(0o640);
	});

	test.skipIf(process.platform === "win32")("applies the default mode on overwrite when not preserving", async () => {
		const dir = createTempDir();
		const path = join(dir, "file.txt");
		await writeFileAtomically(path, "old", { mode: 0o640 });

		await writeFileAtomically(path, "new");

		expect(readFileSync(path, "utf8")).toBe("new");
		expect(statSync(path).mode & 0o777).toBe(PRIVATE_FILE_MODE);
	});

	test("overwrites atomically and leaves no staged sibling", async () => {
		const dir = createTempDir();
		const path = join(dir, "file.txt");
		await writeFileAtomically(path, "first");

		await writeFileAtomically(path, "second");

		expect(readFileSync(path, "utf8")).toBe("second");
		expect(readdirSync(dir).filter((name) => name.includes(".tmp"))).toEqual([]);
	});

	test("removes the staged sibling when publishing fails", async () => {
		const dir = createTempDir();
		const path = join(dir, "file.txt");

		await expect(
			writeFileAtomically(path, "content", {
				replace: async () => {
					throw new Error("publish failed");
				},
			}),
		).rejects.toThrow("publish failed");

		expect(existsSync(path)).toBe(false);
		expect(readdirSync(dir).filter((name) => name.includes(".tmp"))).toEqual([]);
	});

	test("synchronous variant writes content and leaves no staged sibling", () => {
		const dir = createTempDir();
		const path = join(dir, "file.txt");

		writeFileAtomicallySync(path, "content");

		expect(readFileSync(path, "utf8")).toBe("content");
		expect(readdirSync(dir).filter((name) => name.includes(".tmp"))).toEqual([]);
	});

	// Creating symlinks on Windows needs a privilege the test host may not grant; POSIX CI covers it.
	test.skipIf(process.platform === "win32")("writes through a symlink without replacing it", async () => {
		const dir = createTempDir();
		const target = join(dir, "target.txt");
		const alias = join(dir, "alias.txt");
		await writeFileAtomically(target, "old", { mode: 0o640 });
		symlinkSync(target, alias);

		await writeFileAtomically(alias, "new", { preserveExistingMode: true });

		expect(lstatSync(alias).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf8")).toBe("new");
		expect(statSync(target).mode & 0o777).toBe(0o640);
		expect(readdirSync(dir).filter((name) => name.includes(".tmp"))).toEqual([]);
	});

	test.skipIf(process.platform === "win32")("synchronous variant writes through a symlink", () => {
		const dir = createTempDir();
		const target = join(dir, "target.txt");
		const alias = join(dir, "alias.txt");
		writeFileAtomicallySync(target, "old", { mode: 0o600 });
		symlinkSync(target, alias);

		writeFileAtomicallySync(alias, "new", { preserveExistingMode: true });

		expect(lstatSync(alias).isSymbolicLink()).toBe(true);
		expect(readFileSync(target, "utf8")).toBe("new");
		expect(statSync(target).mode & 0o777).toBe(0o600);
	});
});

describe("replaceFileAtomically", () => {
	test("retries a transient EBUSY rename within the Windows budget", async () => {
		let attempts = 0;
		await replaceFileAtomically("staged", "target", {
			rename: async () => {
				attempts++;
				if (attempts < 3) throw makeError("EBUSY");
			},
			sleep: async () => {},
			remove: async () => {},
			now: () => 0,
			isWindows: true,
		});

		expect(attempts).toBe(3);
	});

	test("moves the target aside and replaces it when EPERM persists", async () => {
		const dir = createTempDir();
		const target = join(dir, "target.txt");
		const staged = join(dir, "staged.tmp");
		writeFileSync(target, "old");
		writeFileSync(staged, "new");

		let publishAttempts = 0;
		await replaceFileAtomically(staged, target, {
			rename: async (source, targetPath) => {
				if (source === staged && targetPath === target && publishAttempts++ === 0) {
					throw makeError("EPERM");
				}
				await rename(source, targetPath);
			},
			sleep: async () => {},
			remove: async (path) => {
				await rm(path, { force: true });
			},
			now: () => 0,
			isWindows: false,
		});

		expect(readFileSync(target, "utf8")).toBe("new");
		expect(existsSync(staged)).toBe(false);
		expect(readdirSync(dir).filter((name) => name.includes(".bak"))).toEqual([]);
	});

	test("publishes directly when the target vanished during move-aside", async () => {
		const dir = createTempDir();
		const target = join(dir, "target.txt");
		const staged = join(dir, "staged.tmp");
		writeFileSync(staged, "new"); // target intentionally absent

		let publishAttempts = 0;
		await replaceFileAtomically(staged, target, {
			rename: async (source, targetPath) => {
				if (source === staged && targetPath === target && publishAttempts++ === 0) {
					throw makeError("EPERM");
				}
				await rename(source, targetPath);
			},
			sleep: async () => {},
			remove: async () => {},
			now: () => 0,
			isWindows: false,
		});

		expect(readFileSync(target, "utf8")).toBe("new");
	});

	test("rolls the target back when the publish rename fails", async () => {
		const dir = createTempDir();
		const target = join(dir, "target.txt");
		const staged = join(dir, "staged.tmp");
		writeFileSync(target, "old");
		writeFileSync(staged, "new");

		await expect(
			replaceFileAtomically(staged, target, {
				rename: async (source, targetPath) => {
					if (source === staged && targetPath === target) throw makeError("EPERM");
					await rename(source, targetPath);
				},
				sleep: async () => {},
				remove: async () => {},
				now: () => 0,
				isWindows: false,
			}),
		).rejects.toMatchObject({ code: "EPERM" });

		expect(readFileSync(target, "utf8")).toBe("old");
	});

	test("throws immediately on a non-retryable rename error", async () => {
		await expect(
			replaceFileAtomically("staged", "target", {
				rename: async () => {
					throw makeError("ENOENT");
				},
				sleep: async () => {},
				remove: async () => {},
				now: () => 0,
				isWindows: true,
			}),
		).rejects.toMatchObject({ code: "ENOENT" });
	});
});

describe("replaceFileAtomicallySync", () => {
	test("moves the target aside and replaces it when EPERM persists", () => {
		const dir = createTempDir();
		const target = join(dir, "target.txt");
		const staged = join(dir, "staged.tmp");
		writeFileSync(target, "old");
		writeFileSync(staged, "new");

		let publishAttempts = 0;
		replaceFileAtomicallySync(staged, target, {
			rename: (source, targetPath) => {
				if (source === staged && targetPath === target && publishAttempts++ === 0) {
					throw makeError("EPERM");
				}
				renameSync(source, targetPath);
			},
			sleep: () => {},
			remove: (path) => {
				rmSync(path, { force: true });
			},
			now: () => 0,
			isWindows: false,
		});

		expect(readFileSync(target, "utf8")).toBe("new");
		expect(existsSync(staged)).toBe(false);
		expect(readdirSync(dir).filter((name) => name.includes(".bak"))).toEqual([]);
	});

	test("keeps the target in place when move-aside is disabled", () => {
		const dir = createTempDir();
		const target = join(dir, "target.txt");
		const staged = join(dir, "staged.tmp");
		writeFileSync(target, "old");
		writeFileSync(staged, "new");

		expect(() =>
			replaceFileAtomicallySync(
				staged,
				target,
				{
					rename: () => {
						throw makeError("EPERM");
					},
					sleep: () => {},
					remove: () => {},
					now: () => 0,
					isWindows: false,
				},
				{ allowMoveAside: false },
			),
		).toThrow(/EPERM/);

		// The old target is untouched and the staged sibling is left for the caller to clean up.
		expect(readFileSync(target, "utf8")).toBe("old");
		expect(existsSync(staged)).toBe(true);
		expect(readdirSync(dir).filter((name) => name.includes(".bak"))).toEqual([]);
	});
});
