import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { join } from "node:path";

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
	reason: "missing-target" | "newer-backup";
}

export interface WorkspaceBackupStoreOptions {
	agentDir: string;
	sessionId: string;
	maxBytes?: number;
	onWarning?: (message: string) => void;
}

interface JournalEntry {
	target: string;
	hash: string;
	size: number;
	atMs: number;
}

function isNoEntry(error: unknown): boolean {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * A bounded, per-session, hash-deduplicated backup store under the agent dir. It preserves the
 * immediately previous content of a workspace file before an in-place write, so a crash mid-write
 * leaves a recoverable copy. At most one snapshot is taken per file per turn; identical content is
 * deduplicated by hash; files above the size threshold are skipped with a warning.
 */
export class WorkspaceBackupStore {
	private readonly root: string;
	private readonly blobsDir: string;
	private readonly journalPath: string;
	private readonly maxBytes: number;
	private readonly onWarning: ((message: string) => void) | undefined;
	private readonly turnSnapshots = new Map<string, string>();

	constructor(options: WorkspaceBackupStoreOptions) {
		this.root = join(options.agentDir, "workspace-backups", options.sessionId);
		this.blobsDir = join(this.root, "blobs");
		this.journalPath = join(this.root, "journal.jsonl");
		this.maxBytes = options.maxBytes ?? DEFAULT_BACKUP_MAX_BYTES;
		this.onWarning = options.onWarning;
	}

	/** Snapshot the pre-write content of `targetPath`, at most once per file per turn. */
	snapshot(targetPath: string, content: Buffer): void {
		if (this.turnSnapshots.has(targetPath)) return;
		if (content.length > this.maxBytes) {
			this.skipWarning(targetPath, content.length);
			return;
		}

		const hash = createHash("sha256").update(content).digest("hex");
		mkdirSync(this.blobsDir, { recursive: true });
		const blobPath = join(this.blobsDir, `${hash}.bak`);
		if (!existsSync(blobPath)) {
			writeFileSync(blobPath, content);
		}
		appendFileSync(
			this.journalPath,
			`${JSON.stringify({ target: targetPath, hash, size: content.length, atMs: Date.now() })}\n`,
		);
		this.turnSnapshots.set(targetPath, hash);
	}

	/**
	 * Snapshot the current on-disk bytes of `targetPath`. Stats first so an oversized file is skipped
	 * without reading it into memory.
	 */
	snapshotFromDisk(targetPath: string): void {
		const signature = statSignature(targetPath);
		if (!signature) return;
		if (signature.size > this.maxBytes) {
			this.skipWarning(targetPath, signature.size);
			return;
		}
		const content = readFileSync(targetPath);
		this.snapshot(targetPath, content);
	}

	/** Clear the per-turn dedup map at a turn boundary. */
	resetTurn(): void {
		this.turnSnapshots.clear();
	}

	/**
	 * Recovery candidates for startup: a backup whose target is gone, or clearly older than the
	 * backup (a write that never landed after the snapshot). Never auto-restores; the caller only
	 * surfaces these for the user.
	 */
	listRecoveryCandidates(): RecoveryCandidate[] {
		if (!existsSync(this.journalPath)) return [];
		const latest = new Map<string, JournalEntry>();

		for (const line of readFileSync(this.journalPath, "utf8").split("\n")) {
			if (!line.trim()) continue;
			let entry: JournalEntry;
			try {
				entry = JSON.parse(line) as JournalEntry;
			} catch {
				continue;
			}
			if (typeof entry.target !== "string" || typeof entry.hash !== "string") continue;
			latest.set(entry.target, entry);
		}

		const candidates: RecoveryCandidate[] = [];
		for (const entry of latest.values()) {
			const backupPath = join(this.blobsDir, `${entry.hash}.bak`);
			try {
				const targetStat = statSync(entry.target);
				if (entry.atMs - targetStat.mtimeMs > NEWER_THRESHOLD_MS) {
					candidates.push({ targetPath: entry.target, backupPath, reason: "newer-backup" });
				}
			} catch {
				candidates.push({ targetPath: entry.target, backupPath, reason: "missing-target" });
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

/**
 * Write `content` over `targetPath` in place, preserving inode, mode, hard links and file-watcher
 * identity. The bytes are written before truncation and fsync, so a crash mid-write leaves the old
 * trailing bytes recoverable rather than a truncated file.
 */
export async function writeFileInPlace(targetPath: string, content: string): Promise<void> {
	const bytes = Buffer.from(content, "utf8");
	let handle: FileHandle;
	try {
		handle = await open(targetPath, "r+");
	} catch (error) {
		if (!isNoEntry(error)) throw error;
		handle = await open(targetPath, "w");
	}
	try {
		await handle.write(bytes, 0, bytes.length, 0);
		await handle.truncate(bytes.length);
		await handle.sync();
	} finally {
		await handle.close();
	}
}
