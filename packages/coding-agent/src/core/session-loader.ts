import { createHash, type Hash, randomUUID } from "node:crypto";
import {
	closeSync,
	existsSync,
	fsyncSync,
	ftruncateSync,
	openSync,
	readSync,
	rmSync,
	statSync,
	writeSync,
} from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { replaceFileAtomicallySync, workspaceFileMode } from "../utils/atomic-file.ts";
import { normalizePath } from "../utils/paths.ts";
import { SessionLockError, withSessionLockSync } from "./session-lock.ts";
import type { FileEntry, SessionHeader } from "./session-manager.ts";
import { readSessionFileState, type SessionFileState } from "./session-storage.ts";

const SESSION_READ_BUFFER_SIZE = 1024 * 1024;

/** What a load produced: the parsed entries plus the repair signals the session manager acts on. */
export interface SessionLoadResult {
	entries: FileEntry[];
	/** Non-blank lines (and the torn tail) that failed to parse as a session record. */
	malformedRecords: number;
	/**
	 * True when a torn tail was backed up and truncated: the file was surgically repaired, so the
	 * caller should rewrite a clean canonical copy (which also drops any mid-file malformed lines).
	 */
	needsRewrite: boolean;
	/**
	 * True when a torn tail was detected but its backup failed, the file changed under the reader, or
	 * the repair lock could not be taken: the tail is still in the file and must be repaired before
	 * the next append, or that append would write after the torn bytes.
	 */
	deferredTornRepair: boolean;
	/**
	 * Exact byte size of the file this load describes, including the newline appended for a complete
	 * final record and excluding a truncated torn tail. It is the CAS baseline for the next rewrite.
	 */
	fileSize: number;
	/**
	 * Exact stat state of the file this load describes (size, device, inode, mtime), captured after
	 * any repair. The rewrite compares it with the file under the lock so a same-size concurrent
	 * change is a conflict rather than a silent overwrite.
	 */
	fileState: SessionFileState;
	/**
	 * SHA-256 hasher over the bytes in `fileState`. It is extendable: an append updates it with the
	 * appended record, so the next rewrite can compare content even when inode identity is unusable.
	 */
	contentHasher: Hash;
}

/** Dependency seam for the torn-tail repair; tests inject a failing backup to exercise deferral. */
export interface SessionLoaderOptions {
	/** Copy the raw torn tail to a `.torn-*` sibling. Throws to defer the repair. */
	backupTornTail?(filePath: string, tail: Buffer): void;
	/** Truncate the session file to `length` bytes after a successful backup. */
	truncate?(filePath: string, length: number): void;
	/**
	 * Called after the initial read and before the repair lock is taken. Tests use it to append a
	 * foreign record, proving that the lock-time recheck refuses to mutate a changed file.
	 */
	beforeRepair?(): void;
	/**
	 * Whether a load may mutate the file. Defaults to true. Read-only callers (listing, adopting
	 * foreign entries, fork) pass false so a pure read never repairs or creates a lock.
	 */
	repair?: boolean;
	/**
	 * The caller already holds the session lock. The repair runs inline instead of re-acquiring the
	 * lock, which proper-lockfile cannot do reentrantly. Only pass true from inside
	 * {@link withSessionLockSync}.
	 */
	lockHeld?: boolean;
	/** How long to wait for the session lock. Defaults to the helper's short retry budget. */
	lockMaxWaitMs?: number;
}

/** The stat fields that prove the file did not change between the read and the repair lock. */
interface ReadStat {
	dev: number;
	ino: number;
	size: number;
	mtimeMs: number;
}

interface TailScan {
	fileSize: number;
	lastNewlineOffset: number;
	tail: Buffer;
}

type TailRepairOutcome =
	| { kind: "none"; fileSize: number }
	| { kind: "newline"; fileSize: number; fileState: SessionFileState; contentHasher: Hash }
	| { kind: "truncate"; fileSize: number; fileState: SessionFileState; contentHasher: Hash }
	| { kind: "deferred" };

/** Read exactly `length` bytes from the start of `filePath`. */
function readFilePrefix(filePath: string, length: number): Buffer {
	const buffer = Buffer.allocUnsafe(length);
	const fd = openSync(filePath, "r");
	try {
		let offset = 0;
		while (offset < length) {
			const bytesRead = readSync(fd, buffer, offset, length - offset, offset);
			if (bytesRead === 0) break;
			offset += bytesRead;
		}
		if (offset !== length) {
			throw new Error(`Session file ${filePath} is shorter than the repaired length ${length}`);
		}
	} finally {
		closeSync(fd);
	}
	return buffer;
}

/**
 * Capture the repaired prefix exactly as this repair published it. Runs while the session lock is
 * held. Only the first `expectedSize` bytes are read, so a non-cooperating writer that appends after
 * the repair is not folded into the baseline: the next rewrite then sees a size conflict and adopts
 * its entries instead of dropping them.
 */
function snapshotRepairedFile(
	filePath: string,
	expectedSize: number,
): {
	fileSize: number;
	fileState: SessionFileState;
	contentHasher: Hash;
} {
	const content = readFilePrefix(filePath, expectedSize);
	const fileState = readSessionFileState(filePath);
	if (!fileState) {
		throw new Error(`Session file disappeared after repair: ${filePath}`);
	}
	return {
		fileSize: expectedSize,
		fileState: { ...fileState, size: expectedSize },
		contentHasher: createHash("sha256").update(content),
	};
}

/**
 * Parse one physical line into a session entry, or null when the line is blank or not valid JSON.
 * Exported for the header scan and the session listing, which reuse the same line grammar.
 */
export function parseSessionEntryLine(line: string): FileEntry | null {
	if (!line.trim()) return null;
	try {
		return JSON.parse(line) as FileEntry;
	} catch {
		return null;
	}
}

function writeTornTailSync(filePath: string, tail: Buffer): void {
	const mode = workspaceFileMode();
	const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
	let fd: number | undefined;
	try {
		fd = openSync(tempPath, "wx", mode);
		let offset = 0;
		while (offset < tail.length) {
			const written = writeSync(fd, tail, offset, tail.length - offset, offset);
			if (written <= 0) {
				throw new Error(`Could not back up the torn tail for ${filePath}: write made no progress`);
			}
			offset += written;
		}
		fsyncSync(fd);
		closeSync(fd);
		fd = undefined;
		replaceFileAtomicallySync(tempPath, filePath);
	} catch (error) {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// The descriptor is already gone.
			}
		}
		try {
			rmSync(tempPath, { force: true });
		} catch {
			// The temp is already gone.
		}
		throw error;
	}
}

function defaultTornTailPath(filePath: string): string {
	const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
	return `${filePath}.torn-${timestamp}-${randomUUID()}`;
}

function defaultTruncate(filePath: string, length: number): void {
	const fd = openSync(filePath, "r+");
	try {
		ftruncateSync(fd, length);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

/** Read the byte size, last newline offset, and unterminated tail of the current file. */
function scanTail(filePath: string): TailScan {
	let lastNewlineOffset = -1;
	let fileSize = 0;
	const fd = openSync(filePath, "r");
	try {
		const buffer = Buffer.allocUnsafe(SESSION_READ_BUFFER_SIZE);
		let consumedBytes = 0;
		while (true) {
			const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
			if (bytesRead === 0) break;
			const newline = buffer.lastIndexOf(0x0a, bytesRead - 1);
			if (newline !== -1) {
				lastNewlineOffset = consumedBytes + newline;
			}
			consumedBytes += bytesRead;
		}
		fileSize = consumedBytes;
	} finally {
		closeSync(fd);
	}

	const tailStart = lastNewlineOffset + 1;
	const tailLength = fileSize - tailStart;
	const tail = Buffer.allocUnsafe(tailLength);
	if (tailLength > 0) {
		const tailFd = openSync(filePath, "r");
		try {
			let read = 0;
			while (read < tailLength) {
				const n = readSync(tailFd, tail, read, tailLength - read, tailStart + read);
				if (n === 0) break;
				read += n;
			}
		} finally {
			closeSync(tailFd);
		}
	}
	return { fileSize, lastNewlineOffset, tail };
}

/**
 * Repair the final unterminated segment while the session lock is held. The scan is repeated inside
 * the lock, so a concurrent append is never truncated and a complete record missing its newline is
 * completed rather than treated as torn. When `readStat` is given, a file that changed since the
 * caller's read is left untouched and reported as deferred.
 */
function repairTailUnderLock(
	filePath: string,
	options: SessionLoaderOptions,
	readStat: ReadStat | undefined,
	deferOnBackupFailure: boolean,
): TailRepairOutcome {
	if (readStat !== undefined) {
		const current = statSync(filePath);
		if (
			current.size !== readStat.size ||
			current.mtimeMs !== readStat.mtimeMs ||
			current.dev !== readStat.dev ||
			current.ino !== readStat.ino
		) {
			return { kind: "deferred" };
		}
	}

	const scan = scanTail(filePath);
	if (scan.tail.length === 0) return { kind: "none", fileSize: scan.fileSize };
	const tailText = scan.tail.toString("utf8");
	// A blank trailing tail is harmless; leave it rather than inventing a torn record.
	if (tailText.trim() === "") return { kind: "none", fileSize: scan.fileSize };

	// A complete record that lost only its newline is completed, never truncated.
	if (parseSessionEntryLine(tailText)) {
		const writeFd = openSync(filePath, "r+");
		try {
			writeSync(writeFd, Buffer.from("\n"), 0, 1, scan.fileSize);
			// The truncate path fsyncs; the newline repair is a published record, so it must be durable too.
			fsyncSync(writeFd);
		} finally {
			closeSync(writeFd);
		}
		// The file is now exactly the parsed content with its final newline.
		return { kind: "newline", ...snapshotRepairedFile(filePath, scan.fileSize + 1) };
	}

	const tailStart = scan.lastNewlineOffset + 1;
	try {
		(options.backupTornTail ?? ((path, raw) => writeTornTailSync(defaultTornTailPath(path), raw)))(
			filePath,
			scan.tail,
		);
		(options.truncate ?? defaultTruncate)(filePath, tailStart);
	} catch (error) {
		if (!deferOnBackupFailure) throw error;
		return { kind: "deferred" };
	}
	return { kind: "truncate", ...snapshotRepairedFile(filePath, tailStart) };
}

function isSessionHeader(entry: FileEntry): entry is SessionHeader {
	return entry.type === "session" && typeof (entry as { id?: unknown }).id === "string";
}

/**
 * Load a session file, repairing a torn final tail. The final unterminated segment is parsed first:
 * a complete record keeps the missing newline, while an unparseable tail is copied to a `.torn-*`
 * sibling (via the atomic module) before the file is truncated. Both repairs run under the session
 * lock and recheck the file, and a backup failure defers the repair: the tail is left in place and
 * the caller retries it before its next append.
 */
export function loadSessionFile(filePath: string, options: SessionLoaderOptions = {}): SessionLoadResult {
	const resolvedFilePath = normalizePath(filePath);
	if (!existsSync(resolvedFilePath)) {
		return {
			entries: [],
			malformedRecords: 0,
			needsRewrite: false,
			deferredTornRepair: false,
			fileSize: 0,
			fileState: { size: 0, dev: 0, ino: 0, mtimeMs: 0 },
			contentHasher: createHash("sha256"),
		};
	}

	const readStat: ReadStat = statSync(resolvedFilePath);
	const contentHasher = createHash("sha256");
	const entries: FileEntry[] = [];
	let malformedRecords = 0;
	let pending = "";
	let fileSize = 0;
	let finalEntry: FileEntry | null = null;
	let tornTail = false;

	const fd = openSync(resolvedFilePath, "r");
	try {
		const decoder = new StringDecoder("utf8");
		const buffer = Buffer.allocUnsafe(SESSION_READ_BUFFER_SIZE);
		let consumedBytes = 0;

		while (true) {
			const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
			if (bytesRead === 0) break;

			// Hash the raw bytes, so the digest matches the file exactly regardless of UTF-8 decoding.
			contentHasher.update(buffer.subarray(0, bytesRead));
			const text = decoder.write(buffer.subarray(0, bytesRead));
			// Only the new text is scanned, so a line longer than the read buffer is not rescanned per read.
			let lineStart = 0;
			let newlineIndex = text.indexOf("\n", lineStart);
			while (newlineIndex !== -1) {
				const line = pending + text.slice(lineStart, newlineIndex);
				const entry = parseSessionEntryLine(line);
				if (entry) {
					entries.push(entry);
				} else if (line.trim()) {
					malformedRecords += 1;
				}
				pending = "";
				lineStart = newlineIndex + 1;
				newlineIndex = text.indexOf("\n", lineStart);
			}
			pending += text.slice(lineStart);
			consumedBytes += bytesRead;
		}

		pending += decoder.end();
		fileSize = consumedBytes;

		finalEntry = parseSessionEntryLine(pending);
		if (finalEntry) {
			entries.push(finalEntry);
		} else if (pending.trim()) {
			tornTail = true;
			malformedRecords += 1;
		}
	} finally {
		closeSync(fd);
	}

	const readState: SessionFileState = {
		size: fileSize,
		dev: readStat.dev,
		ino: readStat.ino,
		mtimeMs: readStat.mtimeMs,
	};

	// Validate the header before repairing the file: a non-session file is left untouched so the
	// caller can report it without the loader having destroyed anything.
	if (entries.length === 0) {
		return {
			entries,
			malformedRecords,
			needsRewrite: false,
			deferredTornRepair: false,
			fileSize,
			fileState: readState,
			contentHasher,
		};
	}
	if (!isSessionHeader(entries[0])) {
		return {
			entries: [],
			malformedRecords,
			needsRewrite: false,
			deferredTornRepair: false,
			fileSize,
			fileState: readState,
			contentHasher,
		};
	}

	// A complete final record without a newline needs the newline; an unparseable tail needs the
	// backup-and-truncate repair. Anything else is a clean file.
	const needsMutation = finalEntry !== null || tornTail;
	if (!needsMutation) {
		return {
			entries,
			malformedRecords,
			needsRewrite: false,
			deferredTornRepair: false,
			fileSize,
			fileState: readState,
			contentHasher,
		};
	}
	if (options.repair === false) {
		return {
			entries,
			malformedRecords,
			needsRewrite: false,
			deferredTornRepair: false,
			fileSize,
			fileState: readState,
			contentHasher,
		};
	}

	options.beforeRepair?.();
	let outcome: TailRepairOutcome;
	try {
		const repair = () => repairTailUnderLock(resolvedFilePath, options, readStat, true);
		outcome = options.lockHeld
			? repair()
			: withSessionLockSync(resolvedFilePath, repair, { maxWaitMs: options.lockMaxWaitMs });
	} catch (error) {
		if (!(error instanceof SessionLockError)) {
			throw error;
		}
		// A lock held past the retry budget leaves the file untouched; retry before the next append.
		return {
			entries,
			malformedRecords,
			needsRewrite: false,
			deferredTornRepair: true,
			fileSize,
			fileState: readState,
			contentHasher,
		};
	}

	if (outcome.kind === "deferred") {
		// The file changed between the read and the lock, so the parsed tail is stale. The background
		// retry repairs whatever is on disk then.
		return {
			entries,
			malformedRecords,
			needsRewrite: false,
			deferredTornRepair: true,
			fileSize,
			fileState: readState,
			contentHasher,
		};
	}
	return {
		entries,
		malformedRecords,
		needsRewrite: outcome.kind === "truncate",
		deferredTornRepair: false,
		fileSize: outcome.fileSize,
		fileState: outcome.kind === "none" ? readState : outcome.fileState,
		contentHasher: outcome.kind === "none" ? contentHasher : outcome.contentHasher,
	};
}

/** The exact size a repair left on disk and whether it changed anything. */
export interface TornTailRepairResult {
	repaired: boolean;
	fileSize: number;
	/** Present when `repaired`: the exact post-repair state, for the caller's rewrite baseline. */
	fileState?: SessionFileState;
	/** Present when `repaired`: a SHA-256 hasher over the post-repair bytes. */
	contentHasher?: Hash;
}

/**
 * Retry a previously deferred torn-tail repair under the session lock: back up and truncate the
 * current non-blank tail, or append the missing newline to a complete final record. Returns the
 * exact post-repair size so the caller can use it as its CAS baseline without a second stat. Throws
 * when the lock cannot be taken or the backup fails, so the caller refuses the append instead of
 * writing after the torn bytes.
 */
export function repairTornTail(filePath: string, options: SessionLoaderOptions = {}): TornTailRepairResult {
	const resolvedFilePath = normalizePath(filePath);
	if (!existsSync(resolvedFilePath)) return { repaired: false, fileSize: 0 };

	options.beforeRepair?.();
	const outcome = withSessionLockSync(
		resolvedFilePath,
		() => repairTailUnderLock(resolvedFilePath, options, undefined, false),
		{ maxWaitMs: options.lockMaxWaitMs },
	);
	switch (outcome.kind) {
		case "newline":
		case "truncate":
			return {
				repaired: true,
				fileSize: outcome.fileSize,
				fileState: outcome.fileState,
				contentHasher: outcome.contentHasher,
			};
		case "none":
			return { repaired: false, fileSize: outcome.fileSize };
		case "deferred":
			// Unreachable without a read stat; the file is left as it was.
			return { repaired: false, fileSize: 0 };
	}
}

/** Convenience wrapper returning only the entries. Read-only: it never repairs the file. */
export function loadEntriesFromFile(filePath: string): FileEntry[] {
	return loadSessionFile(filePath, { repair: false }).entries;
}
