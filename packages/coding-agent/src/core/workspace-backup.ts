import { createHash } from "node:crypto";
import {
	appendFileSync,
	closeSync,
	constants,
	existsSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	type Stats,
	statSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomicallySync } from "../utils/atomic-file.ts";

/** Files larger than this are not snapshotted; a warning is emitted instead. */
export const DEFAULT_BACKUP_MAX_BYTES = 1024 * 1024;

/**
 * A backup timestamp must exceed the target mtime by this much to count as "newer". Filesystem mtime
 * has second-level granularity on some filesystems, so a same-second backup must not look newer.
 */
const NEWER_THRESHOLD_MS = 2000;

export interface RecoveryCandidate {
	targetPath: string;
	backupPath: string;
	reason: "missing-target" | "newer-backup" | "interrupted-write";
}

export interface WorkspaceBackupStoreOptions {
	agentDir: string;
	sessionId: string;
	maxBytes?: number;
	onWarning?: (message: string) => void;
	/** Stat seam for tests; defaults to `statSync`. */
	statFile?(path: string): Stats;
}

interface JournalEntry {
	/** Absent on entries written before begin/complete markers existed; those count as completed. */
	kind?: "begin" | "complete";
	target: string;
	hash: string;
	size?: number;
	atMs: number;
}

function isNoEntry(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * A session id becomes a path component under the agent dir, so it must not traverse out of it.
 * Allowed characters are letters, digits, `.`, `_`, and `-`; `.` and `..` are never allowed.
 */
const SAFE_SESSION_ID = /^[A-Za-z0-9._-]+$/;

/**
 * Session ids created by SessionManager are already safe, but a loaded session file may carry an
 * arbitrary header id. Those are replaced by a deterministic hash so the backup stays inside the
 * agent dir and the session still starts.
 */
function sessionBackupDirName(sessionId: string): string {
	if (sessionId !== "." && sessionId !== ".." && SAFE_SESSION_ID.test(sessionId)) return sessionId;
	return `unsafe-${createHash("sha256").update(sessionId).digest("hex")}`;
}

/**
 * A bounded, per-session, hash-deduplicated backup store under the agent dir. It preserves the
 * immediately previous content of a workspace file before an in-place write, so a crash mid-write
 * leaves a recoverable copy. A file is snapshotted before each write, and a completed write reopens
 * the snapshot window for the next one; identical content is deduplicated by hash; files above the
 * size threshold are skipped with a warning.
 */
export class WorkspaceBackupStore {
	private readonly root: string;
	private readonly blobsDir: string;
	private readonly journalPath: string;
	private readonly maxBytes: number;
	private readonly onWarning: ((message: string) => void) | undefined;
	private readonly statFile: (path: string) => Stats;
	/**
	 * Targets snapshotted but not yet marked complete, keyed by target. `markComplete` removes the
	 * entry, so a second write to the same target in one turn snapshots the post-write content again
	 * and opens a new begin/complete pair. Identical content is still deduplicated by blob hash.
	 */
	private readonly turnSnapshots = new Map<string, string>();

	constructor(options: WorkspaceBackupStoreOptions) {
		this.root = join(options.agentDir, "workspace-backups", sessionBackupDirName(options.sessionId));
		this.blobsDir = join(this.root, "blobs");
		this.journalPath = join(this.root, "journal.jsonl");
		this.maxBytes = options.maxBytes ?? DEFAULT_BACKUP_MAX_BYTES;
		this.onWarning = options.onWarning;
		this.statFile = options.statFile ?? statSync;
	}

	/** Snapshot the pre-write content of `targetPath`, at most once per file per turn. */
	snapshot(targetPath: string, content: Buffer): void {
		if (this.turnSnapshots.has(targetPath)) return;
		if (content.length > this.maxBytes) {
			this.skipWarning(targetPath, content.length);
			return;
		}

		const hash = createHash("sha256").update(content).digest("hex");
		// Backups can contain user source, so restrict access: dirs 0700, files 0600. Order matters:
		// blob → journal → target write, so the journal never references a missing blob.
		mkdirSync(this.blobsDir, { recursive: true, mode: 0o700 });
		const blobPath = join(this.blobsDir, `${hash}.bak`);
		let complete = false;
		try {
			complete = statSync(blobPath).size === content.length;
		} catch (error) {
			if (!isNoEntry(error)) throw error;
		}
		if (!complete) {
			// Atomic so a crash mid-write cannot leave a truncated blob the journal references.
			// Keep the published path under contention: an undiscoverable .bak would break recovery.
			writeFileAtomicallySync(blobPath, content, { mode: 0o600, allowMoveAside: false });
		}
		appendFileSync(
			this.journalPath,
			`${JSON.stringify({ kind: "begin", target: targetPath, hash, size: content.length, atMs: Date.now() })}\n`,
			{ mode: 0o600 },
		);
		this.turnSnapshots.set(targetPath, hash);
	}

	/**
	 * Record that the in-place write for `targetPath` finished. A target snapshotted this turn has a
	 * begin entry; anything else (oversized, missing, or deduplicated beyond this turn) is a no-op.
	 * A failed append is a warning, not an error: the file write already succeeded, and a missing
	 * complete only means recovery may report the target more conservatively.
	 */
	markComplete(targetPath: string): void {
		const hash = this.turnSnapshots.get(targetPath);
		if (hash === undefined) return;
		try {
			appendFileSync(
				this.journalPath,
				`${JSON.stringify({ kind: "complete", target: targetPath, hash, atMs: Date.now() })}\n`,
				{ mode: 0o600 },
			);
			// Reopen the snapshot window: the next write in this turn must back up the content this
			// write produced, so a crash during that write is detectable as interrupted.
			this.turnSnapshots.delete(targetPath);
		} catch (error) {
			this.onWarning?.(
				`Could not record completion of the workspace backup for ${targetPath}: ${
					error instanceof Error ? error.message : String(error)
				}`,
			);
		}
	}

	/**
	 * Snapshot the current on-disk bytes of `targetPath`. Stats first so an oversized file is skipped
	 * without reading it into memory.
	 */
	snapshotFromDisk(targetPath: string): void {
		let stats: Stats;
		try {
			stats = lstatSync(targetPath);
		} catch (error) {
			if (isNoEntry(error)) return;
			throw error;
		}
		if (stats.isSymbolicLink()) throw new UnsafeInPlaceWriteError(targetPath);
		const signature = statSignature(targetPath);
		if (!signature) return;
		if (signature.size > this.maxBytes) {
			this.skipWarning(targetPath, signature.size);
			return;
		}
		let content: Buffer;
		if (process.platform === "win32") {
			// lstat immediately before the read; Windows has no O_NOFOLLOW for this sync path.
			content = readFileSync(targetPath);
		} else {
			const fd = openSync(targetPath, constants.O_RDONLY | constants.O_NOFOLLOW);
			try {
				content = readFileSync(fd);
			} finally {
				closeSync(fd);
			}
		}
		this.snapshot(targetPath, content);
	}

	/** Clear the per-turn dedup map at a turn boundary. */
	resetTurn(): void {
		this.turnSnapshots.clear();
	}

	/**
	 * Recovery candidates for startup: a write that began but never completed, a backup whose
	 * target is gone, or a backup clearly older than its target. Never auto-restores; the caller
	 * only surfaces these for the user.
	 */
	listRecoveryCandidates(): RecoveryCandidate[] {
		if (!existsSync(this.journalPath)) return [];
		const states = new Map<
			string,
			{ latest: JournalEntry; latestBegin: JournalEntry | undefined; completed: boolean }
		>();

		for (const line of readFileSync(this.journalPath, "utf8").split("\n")) {
			if (!line.trim()) continue;
			let entry: JournalEntry;
			try {
				entry = JSON.parse(line) as JournalEntry;
			} catch {
				continue;
			}
			if (typeof entry.target !== "string" || typeof entry.hash !== "string") continue;
			if (typeof entry.atMs !== "number") continue;
			if (entry.kind !== undefined && entry.kind !== "begin" && entry.kind !== "complete") continue;

			const state = states.get(entry.target);
			if (entry.kind === "begin") {
				states.set(entry.target, { latest: entry, latestBegin: entry, completed: false });
			} else if (entry.kind === "complete") {
				if (!state) {
					states.set(entry.target, { latest: entry, latestBegin: undefined, completed: true });
					continue;
				}
				state.latest = entry;
				if (
					state.latestBegin !== undefined &&
					state.latestBegin.hash === entry.hash &&
					entry.atMs >= state.latestBegin.atMs
				) {
					state.completed = true;
				}
			} else if (state) {
				// A legacy line (no kind) came from a version that only wrote completed snapshots, so
				// it must not be reported as an interrupted write.
				state.latest = entry;
				state.completed = true;
			} else {
				states.set(entry.target, { latest: entry, latestBegin: undefined, completed: true });
			}
		}

		const candidates: RecoveryCandidate[] = [];
		for (const state of states.values()) {
			let targetStat: Stats;
			try {
				targetStat = this.statFile(state.latest.target);
			} catch (error) {
				// Only a vanished target is recovery-worthy. A permission or I/O error must not be
				// reported as a missing file, which would tell the user their file is gone.
				if (!isNoEntry(error)) {
					this.onWarning?.(
						`Could not inspect workspace backup target ${state.latest.target}: ${
							error instanceof Error ? error.message : String(error)
						}`,
					);
					continue;
				}
				candidates.push({
					targetPath: state.latest.target,
					backupPath: join(this.blobsDir, `${state.latest.hash}.bak`),
					reason: "missing-target",
				});
				continue;
			}

			if (state.latestBegin !== undefined && !state.completed) {
				// The begin names the blob for the content this write started from; a later complete
				// from an older write must not redirect recovery to a stale blob.
				candidates.push({
					targetPath: state.latestBegin.target,
					backupPath: join(this.blobsDir, `${state.latestBegin.hash}.bak`),
					reason: "interrupted-write",
				});
			} else if (state.latest.atMs - targetStat.mtimeMs > NEWER_THRESHOLD_MS) {
				candidates.push({
					targetPath: state.latest.target,
					backupPath: join(this.blobsDir, `${state.latest.hash}.bak`),
					reason: "newer-backup",
				});
			}
		}
		return candidates;
	}

	private skipWarning(targetPath: string, size: number): void {
		this.onWarning?.(`Skipped backup of ${targetPath}: ${size} bytes exceeds the ${this.maxBytes}-byte threshold`);
	}
}

/** A read-time stat signature for the edit stale check. */
export interface FileSignature {
	mtimeMs: number;
	size: number;
}

export function statSignature(path: string): FileSignature | undefined {
	try {
		const stats = statSync(path);
		return { mtimeMs: stats.mtimeMs, size: stats.size };
	} catch (error) {
		if (isNoEntry(error)) return undefined;
		throw error;
	}
}

/**
 * Reject an edit when the target changed since it was read. A file that appeared or disappeared, or
 * any mtime/size drift, counts as stale.
 */
export function isStale(before: FileSignature | undefined, after: FileSignature | undefined): boolean {
	if (before === undefined || after === undefined) return before !== after;
	return before.mtimeMs !== after.mtimeMs || before.size !== after.size;
}

/** The handle operations an in-place write needs; tests inject short or stalled writes. */
export interface InPlaceWriteHandle {
	write(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesWritten: number }>;
	truncate(length: number): Promise<void>;
	sync(): Promise<void>;
	close(): Promise<void>;
}

/**
 * Write `content` over `targetPath` in place, preserving inode, mode, hard links and file-watcher
 * identity. The bytes are written before truncation and fsync, so a crash mid-write leaves the old
 * trailing bytes recoverable rather than a truncated file.
 */
export interface InPlaceWriteOptions {
	/** Reject a final-component symlink at open time (used by the approval-checked tools). */
	noFollow?: boolean;
}

class UnsafeInPlaceWriteError extends Error {
	readonly code = "ELOOP";

	constructor(path: string) {
		super(`refusing to read or write through a symlink: ${path}`);
		this.name = "UnsafeInPlaceWriteError";
	}
}

export async function writeFileInPlace(
	targetPath: string,
	content: string,
	deps: { open?: (path: string, flags: string) => Promise<InPlaceWriteHandle> } = {},
	options: InPlaceWriteOptions = {},
): Promise<void> {
	const noFollow = options.noFollow === true;
	const openFile =
		deps.open ??
		(async (path: string, flags: string) => {
			if (!noFollow) return open(path, flags);
			if (process.platform === "win32") {
				try {
					if (lstatSync(path).isSymbolicLink()) throw new UnsafeInPlaceWriteError(path);
				} catch (error) {
					if (!isNoEntry(error)) throw error;
				}
				return open(path, flags);
			}
			const numericFlags =
				flags === "r+" ? constants.O_RDWR : constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC;
			return open(path, numericFlags | constants.O_NOFOLLOW);
		});
	const bytes = Buffer.from(content, "utf8");
	let handle: InPlaceWriteHandle;
	try {
		handle = await openFile(targetPath, "r+");
	} catch (error) {
		if (!isNoEntry(error)) throw error;
		handle = await openFile(targetPath, "w");
	}
	try {
		let offset = 0;
		while (offset < bytes.length) {
			const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, offset);
			if (bytesWritten <= 0) {
				throw new Error(`Could not write ${targetPath} at offset ${offset}: writeFile made no progress`);
			}
			offset += bytesWritten;
		}
		// Truncate only after every byte landed, so a short write never exposes zero padding.
		await handle.truncate(bytes.length);
		await handle.sync();
	} finally {
		await handle.close();
	}
}

/**
 * A human-readable startup notice for backups that were not applied, or undefined when there are
 * none. It lists the target, the backup path, and the reason; it never restores anything.
 */
export function formatWorkspaceRecoveryNotice(candidates: RecoveryCandidate[]): string | undefined {
	if (candidates.length === 0) return undefined;
	const lines = candidates.map(
		(candidate) => `  - ${candidate.targetPath} (${candidate.reason}): backup at ${candidate.backupPath}`,
	);
	return `Workspace backups were not restored automatically:\n${lines.join("\n")}`;
}
