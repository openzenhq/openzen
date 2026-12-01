import { randomUUID } from "node:crypto";
import {
	closeSync,
	existsSync,
	fstatSync,
	fsyncSync,
	ftruncateSync,
	openSync,
	rmSync,
	statSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import lockfile from "proper-lockfile";
import { fsyncParentDirectorySync, replaceFileAtomicallySync, workspaceFileMode } from "../utils/atomic-file.ts";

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
	/** Publish a staged sibling over the target. Defaults to {@link replaceFileAtomicallySync}. */
	replace?(tempPath: string, targetPath: string): void;
	/** Report a non-fatal fallback (e.g. sameFile fell back to size + mtime). */
	onWarning?(message: string): void;
}

const defaultSessionStorageDeps: SessionStorageDeps = {
	write: (fd, bytes, position) => writeSync(fd, bytes, 0, bytes.length, position),
	statSize: (path) => (existsSync(path) ? statSync(path).size : 0),
	replace: (tempPath, targetPath) => replaceFileAtomicallySync(tempPath, targetPath),
};

/** The file grew or shrank between load and a rewrite; the caller adopts the foreign entries. */
export class SessionSizeMismatchError extends Error {
	readonly path: string;
	readonly expectedSize: number;
	readonly actualSize: number;

	constructor(path: string, expectedSize: number, actualSize: number) {
		super(`Session file ${path} changed size since load (expected ${expectedSize}, found ${actualSize})`);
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
 * across appends (so records do not re-open the file) while locking the sibling `${path}.lock` for
 * each mutation. The rewrite path stages a sibling, fsyncs it, and publishes it with one rename
 * under the same lock, so a reader never observes a half-written session.
 */
export class SessionStorage {
	private readonly path: string;
	private readonly deps: SessionStorageDeps;
	private fd: number | undefined;
	/** True only while this process created the file and no complete write has landed yet. */
	private owned = false;

	constructor(path: string, deps: Partial<SessionStorageDeps> = {}) {
		this.path = path;
		this.deps = { ...defaultSessionStorageDeps, ...deps };
	}

	get sessionPath(): string {
		return this.path;
	}

	/**
	 * Append `content` (one or more newline-terminated records), creating the file on the first
	 * write. A partial write is rolled back with `ftruncate`; if this write created the file and
	 * failed before a complete record landed, the file is deleted. The caller keeps the in-memory
	 * entry only when this returns without throwing.
	 */
	append(content: string): void {
		const release = this.acquireLockSyncWithRetry();
		try {
			this.ensureFd();
			this.ensureSameFile();
			const fd = this.fd!;
			const beforeSize = fstatSync(fd).size;
			const bytes = Buffer.from(content, "utf8");
			const written = this.deps.write(fd, bytes, beforeSize);
			if (written !== bytes.length) {
				ftruncateSync(fd, beforeSize);
				throw new Error(`Partial session append to ${this.path}: wrote ${written} of ${bytes.length} bytes`);
			}
			this.owned = false;
		} catch (error) {
			if (this.owned) {
				this.closeFd();
				try {
					rmSync(this.path, { force: true });
				} catch {
					// The file is already gone; nothing to clean up.
				}
			}
			throw error;
		} finally {
			release();
		}
	}

	/** fsync the open descriptor at a turn boundary; never per record. */
	flushSync(): void {
		if (this.fd !== undefined) {
			fsyncSync(this.fd);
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
		}
	}

	/**
	 * Rewrite the whole file through a staged sibling, asserting `expectedSize` (the size observed
	 * at load) before publishing. A size mismatch means another process appended since the load, so
	 * the caller adopts those entries and retries rather than discarding them.
	 */
	rewrite(content: string, expectedSize: number): void {
		const tempPath = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
		this.stageTemp(tempPath, content);

		const release = this.acquireLockSyncWithRetry();
		try {
			const actualSize = this.deps.statSize(this.path);
			if (actualSize !== expectedSize) {
				throw new SessionSizeMismatchError(this.path, expectedSize, actualSize);
			}
			this.deps.replace!(tempPath, this.path);
			this.closeFd();
		} catch (error) {
			try {
				rmSync(tempPath, { force: true });
			} catch {
				// The temp is already gone; nothing to clean up.
			}
			throw error;
		} finally {
			release();
		}
		fsyncParentDirectorySync(this.path);
	}

	private stageTemp(tempPath: string, content: string): void {
		const mode = existsSync(this.path) ? statSync(this.path).mode & 0o777 : workspaceFileMode();
		const fd = openSync(tempPath, "wx", mode);
		try {
			writeFileSync(fd, content, "utf8");
			fsyncSync(fd);
		} finally {
			closeSync(fd);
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

	private acquireLockSyncWithRetry(): () => void {
		const maxAttempts = 10;
		const delayMs = 20;
		let lastError: unknown;

		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			try {
				return lockfile.lockSync(this.path, { realpath: false, stale: 10_000 });
			} catch (error) {
				const code = errnoCode(error);
				if (code !== "ELOCKED" || attempt === maxAttempts) {
					throw error;
				}
				lastError = error;
				const start = Date.now();
				while (Date.now() - start < delayMs) {
					// Sleep synchronously; the append and rewrite callers are synchronous.
				}
			}
		}

		throw (lastError as Error) ?? new Error(`Failed to acquire session lock for ${this.path}`);
	}
}
