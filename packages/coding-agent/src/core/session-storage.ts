import { createHash, randomUUID } from "node:crypto";
import {
	closeSync,
	existsSync,
	fstatSync,
	fsyncSync,
	ftruncateSync,
	openSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { fsyncParentDirectorySync, replaceFileAtomicallySync, workspaceFileMode } from "../utils/atomic-file.ts";
import { SESSION_LOCK_MAX_WAIT_MS, withSessionLockSync } from "./session-lock.ts";

const IS_WINDOWS = process.platform === "win32";
/** Session publish fails cleanly rather than move-aside; keep its lock hold bounded. */
const SESSION_RENAME_RETRY_MS = 500;

/**
 * The state of a session file at one moment. The rewrite CAS compares it with the file under the
 * lock: size always, device/inode when both sides expose usable values, and a SHA-256 of the bytes
 * when inode identity is unavailable (some Windows filesystems and network shares).
 */
export interface SessionFileState {
	size: number;
	dev: number;
	ino: number;
	mtimeMs: number;
	/** Present when the caller can supply it; used only for the no-identity fallback. */
	hash?: string;
}

/** The stat state of `path`, or undefined when it is absent. Identity is zero when unavailable. */
export function readSessionFileState(path: string): SessionFileState | undefined {
	try {
		const stats = statSync(path);
		return { size: stats.size, dev: stats.dev, ino: stats.ino, mtimeMs: stats.mtimeMs };
	} catch (error) {
		if (errnoCode(error) === "ENOENT") return undefined;
		throw error;
	}
}

function hashFileSync(path: string): string {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** The subset of a file stat the append path needs to prove a descriptor still names its path. */
export interface FileIdentity {
	dev: number;
	ino: number;
	size: number;
	mtimeMs: number;
}

export interface SameFileDeps {
	fstat(fd: number): FileIdentity;
	stat(path: string): FileIdentity;
	isWindows: boolean;
}

const defaultSameFileDeps: SameFileDeps = {
	fstat: (fd) => fstatSync(fd),
	stat: (path) => statSync(path),
	isWindows: process.platform === "win32",
};

export interface SameFileResult {
	same: boolean;
	/** True when inode data was unavailable and the comparison fell back to size + mtime. */
	usedFallback: boolean;
}

/**
 * Whether the open descriptor still names the file at `path`. The append path keeps a descriptor
 * open across appends, so a concurrent rewrite that renames a new file over the path leaves the
 * descriptor pointing at the old, unlinked inode. On POSIX device + inode is authoritative. On
 * Windows `fstat().ino` is not reliable on every filesystem, so a non-zero device + inode is used
 * only when both sides expose one; otherwise the caller's held lock plus path, size and mtime is
 * the fallback (the caller records a warning when `usedFallback` is true).
 */
export function sameFile(fd: number, path: string, deps: SameFileDeps = defaultSameFileDeps): SameFileResult {
	const fdStat = deps.fstat(fd);
	const pathStat = deps.stat(path);

	if (!deps.isWindows) {
		return { same: fdStat.dev === pathStat.dev && fdStat.ino === pathStat.ino, usedFallback: false };
	}

	if (fdStat.dev !== 0 && fdStat.ino !== 0 && pathStat.dev !== 0 && pathStat.ino !== 0) {
		return { same: fdStat.dev === pathStat.dev && fdStat.ino === pathStat.ino, usedFallback: false };
	}

	return { same: fdStat.size === pathStat.size && fdStat.mtimeMs === pathStat.mtimeMs, usedFallback: true };
}

/** Dependency seam for the append write and the rewrite rename; tests inject a partial or failing write. */
export interface SessionStorageDeps {
	/** Write `bytes` to `fd` at `position` and return how many bytes were written. */
	write(fd: number, bytes: Buffer, position: number): number;
	/** Size of the target observed at the rewrite CAS. Defaults to `statSync(path).size`. */
	statSize(path: string): number;
	/** File identity for the rewrite CAS. Defaults to the real stat; tests inject a fixed one. */
	statState?(path: string): SessionFileState | undefined;
	/** Content hash for the rewrite CAS when device/inode identity is unusable. */
	hashFile?(path: string): string;
	/** Publish a staged sibling over the target. Defaults to {@link replaceFileAtomicallySync}. */
	replace?(tempPath: string, targetPath: string): void;
	/** Report a non-fatal fallback (e.g. sameFile fell back to size + mtime). */
	onWarning?(message: string): void;
}

const defaultSessionStorageDeps: SessionStorageDeps = {
	write: (fd, bytes, position) => writeSync(fd, bytes, 0, bytes.length, position),
	statSize: (path) => (existsSync(path) ? statSync(path).size : 0),
	hashFile: hashFileSync,
	replace: (tempPath, targetPath) =>
		replaceFileAtomicallySync(tempPath, targetPath, undefined, {
			allowMoveAside: false,
			retryBudgetMs: SESSION_RENAME_RETRY_MS,
		}),
};

/** The file grew or shrank between load and a rewrite; the caller adopts the foreign entries. */
export class SessionSizeMismatchError extends Error {
	readonly path: string;
	readonly expectedSize: number;
	readonly actualSize: number;

	constructor(path: string, expectedSize: number, actualSize: number) {
		super(`Session file ${path} changed since load (expected ${expectedSize} bytes, found ${actualSize})`);
		this.name = "SessionSizeMismatchError";
		this.path = path;
		this.expectedSize = expectedSize;
		this.actualSize = actualSize;
	}
}

function errnoCode(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null) return undefined;
	const code = (error as { code?: unknown }).code;
	return typeof code === "string" ? code : undefined;
}

/**
 * The append/rewrite file store behind a session manager. The append path keeps a descriptor open
 * across appends on POSIX; on Windows it closes after each locked write so another process's publish
 * rename does not fail with EPERM. Every mutation locks the sibling `${path}.lock`. The rewrite path
 * stages a sibling, fsyncs it, closes its own descriptor, and publishes it with one rename under the
 * same lock, so a reader never observes a half-written session.
 */
export class SessionStorage {
	private readonly path: string;
	private readonly deps: SessionStorageDeps;
	private fd: number | undefined;
	/** True only while this process created the file and no complete write has landed yet. */
	private owned = false;
	/** Set when a failed append could not be truncated back to its starting size. */
	private repairRequired = false;

	constructor(path: string, deps: Partial<SessionStorageDeps> = {}) {
		this.path = path;
		this.deps = { ...defaultSessionStorageDeps, ...deps };
	}

	get sessionPath(): string {
		return this.path;
	}

	/** Route non-fatal storage warnings (e.g. the sameFile fallback) to the host. */
	setWarningHandler(handler: (message: string) => void): void {
		this.deps.onWarning = handler;
	}

	/**
	 * Append `content` (one or more newline-terminated records), creating the file on the first
	 * write. Any failure after bytes may have landed is rolled back with `ftruncate`; if that fails,
	 * `requiresRepair` tells the caller to repair before the next write. If this write created the
	 * file and failed before a complete record landed, the file is deleted. The caller keeps the
	 * in-memory entry only when this returns without throwing. On Windows the descriptor is closed
	 * after a successful write so another process can publish a rewrite.
	 */
	append(content: string): SessionFileState {
		return withSessionLockSync(
			this.path,
			() => {
				let beforeSize: number | undefined;
				try {
					this.ensureFd();
					this.ensureSameFile();
					const fd = this.fd!;
					beforeSize = fstatSync(fd).size;
					const bytes = Buffer.from(content, "utf8");
					const written = this.deps.write(fd, bytes, beforeSize);
					if (written !== bytes.length) {
						ftruncateSync(fd, beforeSize);
						throw new Error(`Partial session append to ${this.path}: wrote ${written} of ${bytes.length} bytes`);
					}
					this.owned = false;
					// fstat the open descriptor, so the rewrite baseline reflects this exact append.
					const stats = fstatSync(fd);
					const state = { size: stats.size, dev: stats.dev, ino: stats.ino, mtimeMs: stats.mtimeMs };
					// On Windows a retained descriptor makes another process's publish rename fail
					// with EPERM. Close it after the locked write; the next append reopens.
					if (IS_WINDOWS) this.closeFd();
					return state;
				} catch (error) {
					this.rollbackFailedAppend(beforeSize);
					throw error;
				}
			},
			{ maxWaitMs: SESSION_LOCK_MAX_WAIT_MS },
		);
	}

	/** Whether a failed append left bytes that must be repaired before the next write. */
	requiresRepair(): boolean {
		return this.repairRequired;
	}

	/** Clear the repair flag after the manager repaired the tail. */
	clearRepairRequired(): void {
		this.repairRequired = false;
	}

	/** fsync the session file at a turn boundary; never per record. */
	flushSync(): void {
		if (this.fd !== undefined) {
			fsyncSync(this.fd);
			return;
		}
		if (IS_WINDOWS) {
			try {
				this.fsyncPathSync();
			} catch (error) {
				// A concurrent publish can make the path briefly unavailable. The writer that
				// published fsynced its own copy; report instead of failing the turn.
				this.deps.onWarning?.(
					`Could not fsync session file ${this.path}: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
	}

	/** fsync and close the descriptor (session teardown). */
	close(): void {
		if (this.fd !== undefined) {
			try {
				fsyncSync(this.fd);
			} catch {
				// The descriptor may already be gone.
			}
			this.closeFd();
			return;
		}
		if (IS_WINDOWS) {
			try {
				this.fsyncPathSync();
			} catch {
				// Teardown is best-effort; a turn boundary already flushed the file.
			}
		}
	}

	/**
	 * Rewrite the whole file through a staged sibling, asserting the expected size and signature
	 * before publishing. A mismatch means another process changed the file since the load, so the
	 * caller adopts its entries and retries rather than discarding them. The signature check is
	 * stronger than a size check: two same-size divergent rewrites would otherwise silently lose one
	 * writer's entries. Device/inode detect the rename-based writers; when they are unavailable, mtime
	 * and then a content hash decide. `expected` stays a number for callers that only know a size (a
	 * freshly created sibling).
	 *
	 * On Windows the parent-directory fsync is skipped (see `fsyncParentDirectorySync`); the rename
	 * is still atomic for readers and survives a process crash.
	 */
	rewrite(content: string, expected: number | SessionFileState): SessionFileState {
		const tempPath = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
		let published = false;
		let state: SessionFileState | undefined;
		try {
			this.stageTemp(tempPath, content);
			// The lock is acquired after staging so the temp exists on disk while it is held. Both
			// steps are inside this try, so a failed lock cannot leave the staged temp behind.
			state = withSessionLockSync(
				this.path,
				() => {
					const expectedSize = typeof expected === "number" ? expected : expected.size;
					const actual = this.currentState();
					if (
						actual.size !== expectedSize ||
						(typeof expected !== "number" && !this.signatureMatches(actual, expected))
					) {
						throw new SessionSizeMismatchError(this.path, expectedSize, actual.size);
					}
					// A descriptor held by this process makes a Windows rename-over fail with EPERM.
					// Close it before publishing; the next append reopens.
					this.closeFdForPublish();
					this.deps.replace!(tempPath, this.path);
					published = true;
					const stats = statSync(this.path);
					return { size: stats.size, dev: stats.dev, ino: stats.ino, mtimeMs: stats.mtimeMs };
				},
				{ maxWaitMs: SESSION_LOCK_MAX_WAIT_MS },
			);
		} finally {
			if (!published) {
				try {
					rmSync(tempPath, { force: true });
				} catch {
					// The temp is already gone; nothing to clean up.
				}
			}
		}
		fsyncParentDirectorySync(this.path);
		if (state === undefined) {
			throw new Error(`Session rewrite for ${this.path} produced no file state`);
		}
		return state;
	}

	/** The current file state; identity is zeroed when the path is absent. */
	private currentState(): SessionFileState {
		const size = this.deps.statSize(this.path);
		try {
			const stats = this.deps.statState ? this.deps.statState(this.path) : statSync(this.path);
			if (stats === undefined) return { size, dev: 0, ino: 0, mtimeMs: 0 };
			return { size, dev: stats.dev, ino: stats.ino, mtimeMs: stats.mtimeMs };
		} catch (error) {
			if (errnoCode(error) === "ENOENT") return { size, dev: 0, ino: 0, mtimeMs: 0 };
			throw error;
		}
	}

	/**
	 * Whether the file still matches the expected state. Device/inode is authoritative when both
	 * sides expose one. Otherwise mtime is a cheap signal, and a content hash settles the same-size,
	 * same-mtime case (as on some Windows network shares).
	 */
	private signatureMatches(actual: SessionFileState, expected: SessionFileState): boolean {
		if (expected.dev !== 0 && expected.ino !== 0 && actual.dev !== 0 && actual.ino !== 0) {
			return expected.dev === actual.dev && expected.ino === actual.ino;
		}
		if (expected.mtimeMs !== actual.mtimeMs) return false;
		if (expected.hash === undefined) return true;
		return (this.deps.hashFile ?? hashFileSync)(this.path) === expected.hash;
	}

	private stageTemp(tempPath: string, content: string): void {
		const mode = existsSync(this.path) ? statSync(this.path).mode & 0o777 : workspaceFileMode();
		const fd = openSync(tempPath, "wx", mode);
		let complete = false;
		try {
			writeFileSync(fd, content, "utf8");
			fsyncSync(fd);
			complete = true;
		} finally {
			closeSync(fd);
			if (!complete) {
				try {
					rmSync(tempPath, { force: true });
				} catch {
					// The temp is already gone; nothing to clean up.
				}
			}
		}
	}

	private ensureFd(): void {
		if (this.fd !== undefined) return;
		try {
			// "wx" (no O_APPEND) so the descriptor keeps write access for the partial-write rollback:
			// an append-only handle (`"a"`/`"ax"`) cannot `ftruncate` on Windows.
			this.fd = openSync(this.path, "wx");
			this.owned = true;
		} catch (error) {
			if (errnoCode(error) === "EEXIST") {
				// "r+" is read-write without truncation or append; appends use an explicit position
				// under the held lock, so O_APPEND atomicity is not needed.
				this.fd = openSync(this.path, "r+");
				this.owned = false;
			} else {
				throw error;
			}
		}
	}

	private ensureSameFile(): void {
		const result = sameFile(this.fd!, this.path);
		if (result.usedFallback) {
			this.deps.onWarning?.(`sameFile fell back to size + mtime for ${this.path} (inode data unavailable)`);
		}
		if (!result.same) {
			// A rewrite renamed a new file over the path; reopen so we append to the current inode.
			this.closeFd();
			this.ensureFd();
		}
	}

	private closeFd(): void {
		if (this.fd === undefined) return;
		try {
			closeSync(this.fd);
		} catch {
			// The descriptor is already closed.
		}
		this.fd = undefined;
		this.owned = false;
	}

	/**
	 * The publish path must not retain the descriptor: on Windows the rename returns EPERM while the
	 * target is open. A failed close must abort the publish, not proceed and force a move-aside.
	 */
	private closeFdForPublish(): void {
		const fd = this.fd;
		if (fd === undefined) return;
		this.fd = undefined;
		this.owned = false;
		try {
			closeSync(fd);
		} catch (error) {
			throw new Error(
				`Could not close the session file descriptor before publishing ${this.path}: ${
					error instanceof Error ? error.message : String(error)
				}`,
				{ cause: error },
			);
		}
	}

	/**
	 * A failed append may have written bytes before throwing (not just a short return). Truncate back
	 * to the pre-write size; if that fails, mark the file for repair so the next write does not append
	 * after the partial bytes.
	 */
	private rollbackFailedAppend(beforeSize: number | undefined): void {
		const wasOwned = this.owned;
		if (this.fd !== undefined && beforeSize !== undefined) {
			try {
				ftruncateSync(this.fd, beforeSize);
			} catch {
				this.repairRequired = true;
			}
		}
		this.closeFd();
		if (wasOwned) {
			try {
				rmSync(this.path, { force: true });
			} catch {
				// The file is already gone; nothing to clean up.
			}
		}
	}

	/** Flush the file by path when no descriptor is retained (Windows append path). */
	private fsyncPathSync(): void {
		if (!existsSync(this.path)) return;
		let fd: number | undefined;
		try {
			fd = openSync(this.path, "r+");
			fsyncSync(fd);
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
}
