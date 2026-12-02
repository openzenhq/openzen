import lockfile from "proper-lockfile";
import { resolvePublishTargetPath } from "../utils/atomic-file.ts";

const LOCK_ATTEMPTS = 10;
const LOCK_RETRY_DELAY_MS = 20;
const LOCK_STALE_MS = 10_000;
const DEFAULT_LOCK_WAIT_MS = LOCK_ATTEMPTS * LOCK_RETRY_DELAY_MS;

/** Windows scanners and antivirus can surface transient permission errors while creating the lock. */
const RETRYABLE_LOCK_ERRORS: ReadonlySet<string> = new Set(["ELOCKED", "EPERM", "EACCES", "EBUSY"]);

/**
 * Session append/rewrite wait longer than the default so an append can outlast a publish critical
 * section. The session publish retry budget is 500 ms; 1.5 s leaves margin for lock acquisition.
 */
export const SESSION_LOCK_MAX_WAIT_MS = 1_500;

export interface SessionLockOptions {
	/** Total time to wait for `ELOCKED` before reporting a {@link SessionLockError}. */
	maxWaitMs?: number;
}

function errnoCode(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null) return undefined;
	const code = (error as { code?: unknown }).code;
	return typeof code === "string" ? code : undefined;
}

/**
 * A lock could not be acquired, whatever the underlying errno. Callers that can defer work treat it
 * as "another process is writing"; errors thrown by the locked callback are never wrapped.
 */
export class SessionLockError extends Error {
	readonly path: string;

	constructor(path: string, cause: unknown) {
		super(`Failed to acquire the session lock for ${path}`, { cause });
		this.name = "SessionLockError";
		this.path = path;
	}
}

/**
 * Run `fn` while holding the sibling `${path}.lock` taken with proper-lockfile. `realpath: false`
 * keeps the lock next to the path even when it does not exist yet, and `stale: 10_000` recovers a
 * lock left by a crashed process. A held lock reports `ELOCKED`; that is retried briefly because a
 * concurrent writer normally holds it for one short append. Any acquisition failure, or a lock still
 * held after the retry budget, surfaces as {@link SessionLockError} regardless of the platform errno
 * (Windows scanners also report `EPERM`/`EACCES`/`EBUSY`). Errors from `fn` propagate unchanged.
 *
 * This module deliberately depends only on proper-lockfile, so both the session manager and the
 * loader can use it without creating an import cycle.
 */
export function withSessionLockSync<T>(path: string, fn: () => T, options: SessionLockOptions = {}): T {
	const maxWaitMs = options.maxWaitMs ?? DEFAULT_LOCK_WAIT_MS;
	const deadline = Date.now() + maxWaitMs;
	// Lock the real target when the path is a symlink, so an alias and its target share one lock.
	const lockPath = resolvePublishTargetPath(path);
	while (true) {
		let release: () => void;
		try {
			release = lockfile.lockSync(lockPath, { realpath: false, stale: LOCK_STALE_MS });
		} catch (error) {
			if (!RETRYABLE_LOCK_ERRORS.has(errnoCode(error) ?? "")) {
				throw new SessionLockError(path, error);
			}
			const remaining = deadline - Date.now();
			if (remaining <= 0) {
				throw new SessionLockError(path, error);
			}
			const start = Date.now();
			const delayMs = Math.min(LOCK_RETRY_DELAY_MS, remaining);
			while (Date.now() - start < delayMs) {
				// Synchronous retry; every caller of this helper is synchronous.
			}
			continue;
		}
		try {
			return fn();
		} finally {
			release();
		}
	}
}
