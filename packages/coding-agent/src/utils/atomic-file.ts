import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, openSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { chmod, open, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

const RENAME_RETRY_BUDGET_MS = 2_000;
const RENAME_RETRY_INITIAL_MS = 5;
const RENAME_RETRY_MAX_MS = 100;

/** Private state (auth.json, install-id, approval cache) is owner-only. */
export const PRIVATE_FILE_MODE = 0o600;

// The no-argument `process.umask()` getter is deprecated, so read the mask once at module load via
// the setter's return value. Module load is synchronous (no async fs can interleave), and the umask
// is a startup constant, so caching it is safe.
const PROCESS_UMASK: number = (() => {
	const previous = process.umask(0o022);
	process.umask(previous);
	return previous;
})();

/** Mode for a new workspace file, narrowed by the process umask. */
export function workspaceFileMode(): number {
	return 0o666 & ~PROCESS_UMASK;
}

function errnoCode(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null) return undefined;
	const code = (error as { code?: unknown }).code;
	return typeof code === "string" ? code : undefined;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// Atomics.wait is the only portable blocking sleep in Node. The synchronous publish path uses it
// for the Windows rename-retry backoff so its timing matches the async variant.
const syncSleepArray = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms: number): void {
	Atomics.wait(syncSleepArray, 0, 0, ms);
}

/**
 * The publish seam for {@link replaceFileAtomically}. Production uses real filesystem operations;
 * tests inject these to simulate Windows `EPERM`/`EBUSY`/`EEXIST` without platform-specific fs
 * tricks. `isWindows` gates the transient retry; it is a dependency so the Windows logic runs on
 * any test host.
 */
export interface ReplaceFileDeps {
	rename(source: string, target: string): Promise<void>;
	sleep(ms: number): Promise<void>;
	remove(path: string): Promise<void>;
	now(): number;
	isWindows: boolean;
}

const defaultReplaceDeps: ReplaceFileDeps = {
	rename: (source, target) => rename(source, target),
	sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
	remove: (path) => rm(path, { force: true }),
	now: () => Date.now(),
	isWindows: process.platform === "win32",
};

/** Synchronous publish seam, mirroring {@link ReplaceFileDeps}. */
export interface ReplaceFileSyncDeps {
	rename(source: string, target: string): void;
	sleep(ms: number): void;
	remove(path: string): void;
	now(): number;
	isWindows: boolean;
}

const defaultReplaceSyncDeps: ReplaceFileSyncDeps = {
	rename: (source, target) => renameSync(source, target),
	sleep: sleepSync,
	remove: (path) => rmSync(path, { force: true }),
	now: () => Date.now(),
	isWindows: process.platform === "win32",
};

async function moveAsideAndReplace(
	tempPath: string,
	targetPath: string,
	renameError: unknown,
	deps: ReplaceFileDeps,
): Promise<void> {
	const backupPath = `${targetPath}.${process.pid}.${randomUUID()}.bak`;
	try {
		await deps.rename(targetPath, backupPath);
	} catch (error) {
		// The target vanished between the failed rename and the move-aside; publish directly.
		if (errnoCode(error) === "ENOENT") {
			await deps.rename(tempPath, targetPath);
			return;
		}
		throw renameError;
	}

	try {
		await deps.rename(tempPath, targetPath);
	} catch (replaceError) {
		try {
			await deps.rename(backupPath, targetPath);
		} catch (rollbackError) {
			throw new Error(
				`Failed to replace ${targetPath} after ${errorMessage(renameError)} (retry: ${errorMessage(
					replaceError,
				)}; rollback: ${errorMessage(rollbackError)})`,
				{ cause: renameError },
			);
		}
		throw replaceError;
	}

	// Best-effort: a leftover `.bak` is a recoverable artifact, never a lost write.
	await deps.remove(backupPath).catch(() => {});
}

function moveAsideAndReplaceSync(
	tempPath: string,
	targetPath: string,
	renameError: unknown,
	deps: ReplaceFileSyncDeps,
): void {
	const backupPath = `${targetPath}.${process.pid}.${randomUUID()}.bak`;
	try {
		deps.rename(targetPath, backupPath);
	} catch (error) {
		if (errnoCode(error) === "ENOENT") {
			deps.rename(tempPath, targetPath);
			return;
		}
		throw renameError;
	}

	try {
		deps.rename(tempPath, targetPath);
	} catch (replaceError) {
		try {
			deps.rename(backupPath, targetPath);
		} catch (rollbackError) {
			throw new Error(
				`Failed to replace ${targetPath} after ${errorMessage(renameError)} (retry: ${errorMessage(
					replaceError,
				)}; rollback: ${errorMessage(rollbackError)})`,
				{ cause: renameError },
			);
		}
		throw replaceError;
	}

	try {
		deps.remove(backupPath);
	} catch {
		// Best-effort cleanup; see the async variant.
	}
}

/**
 * Publish a staged sibling over a target with one rename, so a reader never observes a missing or
 * half-written file. A target held open without `FILE_SHARE_DELETE` reports `EBUSY` (and scanners
 * or indexers can report `EPERM`/`EACCES`) until the last holder closes: those are retried within a
 * two-second budget. A persistent `EPERM`/`EEXIST` moves the old destination aside, renames the
 * temp in, and rolls the old file back if the second rename fails.
 */
export async function replaceFileAtomically(
	tempPath: string,
	targetPath: string,
	deps: ReplaceFileDeps = defaultReplaceDeps,
): Promise<void> {
	const deadline = deps.now() + RENAME_RETRY_BUDGET_MS;
	for (let failures = 0; ; failures++) {
		try {
			await deps.rename(tempPath, targetPath);
			return;
		} catch (error) {
			const code = errnoCode(error);
			if (deps.isWindows && (code === "EBUSY" || code === "EPERM" || code === "EACCES")) {
				const remaining = deadline - deps.now();
				if (remaining > 0) {
					await deps.sleep(Math.min(remaining, RENAME_RETRY_MAX_MS, RENAME_RETRY_INITIAL_MS * 2 ** failures));
					continue;
				}
			}
			if (code === "EPERM" || code === "EEXIST") {
				await moveAsideAndReplace(tempPath, targetPath, error, deps);
				return;
			}
			throw error;
		}
	}
}

/** Synchronous sibling of {@link replaceFileAtomically} with the same retry and move-aside. */
export function replaceFileAtomicallySync(
	tempPath: string,
	targetPath: string,
	deps: ReplaceFileSyncDeps = defaultReplaceSyncDeps,
): void {
	const deadline = deps.now() + RENAME_RETRY_BUDGET_MS;
	for (let failures = 0; ; failures++) {
		try {
			deps.rename(tempPath, targetPath);
			return;
		} catch (error) {
			const code = errnoCode(error);
			if (deps.isWindows && (code === "EBUSY" || code === "EPERM" || code === "EACCES")) {
				const remaining = deadline - deps.now();
				if (remaining > 0) {
					deps.sleep(Math.min(remaining, RENAME_RETRY_MAX_MS, RENAME_RETRY_INITIAL_MS * 2 ** failures));
					continue;
				}
			}
			if (code === "EPERM" || code === "EEXIST") {
				moveAsideAndReplaceSync(tempPath, targetPath, error, deps);
				return;
			}
			throw error;
		}
	}
}

export interface WriteFileOptions {
	/** Mode for a newly created file. Defaults to {@link PRIVATE_FILE_MODE}. */
	mode?: number;
	/** Keep the existing target's mode instead of `mode` when overwriting. */
	preserveExistingMode?: boolean;
	/** Publish seam; defaults to {@link replaceFileAtomically}. Tests inject a failing replace. */
	replace?: (tempPath: string, targetPath: string) => Promise<void>;
	/** Publish seam for the synchronous variant; defaults to {@link replaceFileAtomicallySync}. */
	replaceSync?: (tempPath: string, targetPath: string) => void;
}

async function resolveTargetMode(filePath: string, options?: WriteFileOptions): Promise<number> {
	const mode = options?.mode ?? PRIVATE_FILE_MODE;
	if (!options?.preserveExistingMode) return mode;
	try {
		const existing = await stat(filePath);
		return existing.mode & 0o777;
	} catch (error) {
		if (errnoCode(error) === "ENOENT") return mode;
		throw error;
	}
}

function resolveTargetModeSync(filePath: string, options?: WriteFileOptions): number {
	const mode = options?.mode ?? PRIVATE_FILE_MODE;
	if (!options?.preserveExistingMode) return mode;
	try {
		const existing = statSync(filePath);
		return existing.mode & 0o777;
	} catch (error) {
		if (errnoCode(error) === "ENOENT") return mode;
		throw error;
	}
}

/**
 * Flush a directory entry after a rename so a power loss cannot lose the published file. Directory
 * fsync is not supported on every POSIX filesystem (macOS returns `EINVAL`), so it is best-effort:
 * the write is already atomic for readers and durable against process crash without it.
 */
async function fsyncParentDirectory(filePath: string): Promise<void> {
	if (process.platform === "win32") return;
	let handle: FileHandle | undefined;
	try {
		handle = await open(dirname(filePath), "r");
		await handle.sync();
	} catch {
		// Best-effort, see above.
	} finally {
		await handle?.close().catch(() => {});
	}
}

export function fsyncParentDirectorySync(filePath: string): void {
	if (process.platform === "win32") return;
	let fd: number | undefined;
	try {
		fd = openSync(dirname(filePath), "r");
		fsyncSync(fd);
	} catch {
		// Best-effort, see above.
	} finally {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// The descriptor is already gone.
			}
		}
	}
}

/**
 * Write `content` to `filePath` through a private temp sibling and publish it with one rename, so a
 * reader never observes a half-written file and a failed write leaves the destination untouched.
 * The temp is created with the resolved mode and `chmod`ed to that exact mode before publishing, so
 * an aggressive umask cannot narrow private-state files below their intended permissions.
 */
export async function writeFileAtomically(
	filePath: string,
	content: string,
	options?: WriteFileOptions,
): Promise<void> {
	const mode = await resolveTargetMode(filePath, options);
	const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
	let removeTemp = false;
	try {
		const handle = await open(tempPath, "wx", mode);
		removeTemp = true;
		try {
			await handle.writeFile(content, "utf8");
			await handle.sync();
		} finally {
			await handle.close();
		}
		await chmod(tempPath, mode);
		await (options?.replace ?? replaceFileAtomically)(tempPath, filePath);
		removeTemp = false;
	} finally {
		if (removeTemp) {
			await rm(tempPath, { force: true }).catch(() => {});
		}
	}
	await fsyncParentDirectory(filePath);
}

/** Synchronous sibling of {@link writeFileAtomically} with the same retry and move-aside. */
export function writeFileAtomicallySync(filePath: string, content: string, options?: WriteFileOptions): void {
	const mode = resolveTargetModeSync(filePath, options);
	const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
	let removeTemp = false;
	try {
		const fd = openSync(tempPath, "wx", mode);
		removeTemp = true;
		try {
			writeFileSync(fd, content, "utf8");
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		chmodSync(tempPath, mode);
		(options?.replaceSync ?? replaceFileAtomicallySync)(tempPath, filePath);
		removeTemp = false;
	} finally {
		if (removeTemp) {
			try {
				rmSync(tempPath, { force: true });
			} catch {
				// Best-effort cleanup of the staged sibling.
			}
		}
	}
	fsyncParentDirectorySync(filePath);
}
