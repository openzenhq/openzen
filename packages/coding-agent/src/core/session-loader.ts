import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, ftruncateSync, openSync, readSync, rmSync, writeSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { replaceFileAtomicallySync, workspaceFileMode } from "../utils/atomic-file.ts";
import { normalizePath } from "../utils/paths.ts";
import type { FileEntry, SessionHeader } from "./session-manager.ts";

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
}

/** Dependency seam for the torn-tail repair; tests inject a failing backup to exercise deferral. */
export interface SessionLoaderOptions {
	/** Copy the raw torn tail to a `.torn-*` sibling. Throws to defer the repair. */
	backupTornTail?(filePath: string, tail: Buffer): void;
	/** Truncate the session file to `length` bytes after a successful backup. */
	truncate?(filePath: string, length: number): void;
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
		writeSync(fd, tail, 0, tail.length, 0);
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
	} finally {
		closeSync(fd);
	}
}

function isSessionHeader(entry: FileEntry): entry is SessionHeader {
	return entry.type === "session" && typeof (entry as { id?: unknown }).id === "string";
}

/**
 * Load a session file, repairing a torn final tail. The final unterminated segment is parsed first:
 * a complete record keeps the missing newline, while an unparseable tail is copied to a `.torn-*`
 * sibling (via the atomic module) before the file is truncated. A backup failure defers the repair:
 * the tail is left in place and the next load retries it.
 */
export function loadSessionFile(filePath: string, options: SessionLoaderOptions = {}): SessionLoadResult {
	const resolvedFilePath = normalizePath(filePath);
	if (!existsSync(resolvedFilePath)) {
		return { entries: [], malformedRecords: 0, needsRewrite: false };
	}

	const entries: FileEntry[] = [];
	let malformedRecords = 0;
	let pending = "";
	let lastNewlineOffset = -1;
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

			// A `0x0a` byte is never part of a multi-byte UTF-8 sequence, so the raw-buffer scan
			// yields the absolute byte offset of the last newline independently of decoder hold-back.
			const newline = buffer.lastIndexOf(0x0a, bytesRead - 1);
			if (newline !== -1) {
				lastNewlineOffset = consumedBytes + newline;
			}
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

	// Validate the header before repairing the file: a non-session file is left untouched so the
	// caller can report it without the loader having destroyed anything.
	if (entries.length === 0) {
		return { entries, malformedRecords, needsRewrite: false };
	}
	if (!isSessionHeader(entries[0])) {
		return { entries: [], malformedRecords, needsRewrite: false };
	}

	// A complete final record without a newline is kept: append the missing newline.
	if (finalEntry && pending) {
		const writeFd = openSync(resolvedFilePath, "r+");
		try {
			writeSync(writeFd, Buffer.from("\n"), 0, 1, fileSize);
		} finally {
			closeSync(writeFd);
		}
		return { entries, malformedRecords, needsRewrite: false };
	}

	if (!tornTail) {
		return { entries, malformedRecords, needsRewrite: false };
	}

	// Back up the raw tail before truncating. A backup failure defers the repair: the tail stays in
	// the file and the next load retries, so no torn bytes are ever dropped without a backup.
	const tailStart = lastNewlineOffset + 1;
	const tailLength = fileSize - tailStart;
	const tail = Buffer.allocUnsafe(tailLength);
	if (tailLength > 0) {
		const tailFd = openSync(resolvedFilePath, "r");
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

	try {
		(options.backupTornTail ?? ((path, raw) => writeTornTailSync(defaultTornTailPath(path), raw)))(
			resolvedFilePath,
			tail,
		);
		(options.truncate ?? defaultTruncate)(resolvedFilePath, tailStart);
	} catch {
		// Deferred repair: the tail was not truncated, so the next load re-detects and retries it.
		return { entries, malformedRecords, needsRewrite: false };
	}

	return { entries, malformedRecords, needsRewrite: true };
}

/** Convenience wrapper returning only the entries, matching the pre-extraction call sites. */
export function loadEntriesFromFile(filePath: string): FileEntry[] {
	return loadSessionFile(filePath).entries;
}
