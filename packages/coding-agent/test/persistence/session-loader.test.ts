import {
	appendFileSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import lockfile from "proper-lockfile";
import { afterEach, describe, expect, test } from "vitest";
import { loadEntriesFromFile, loadSessionFile, repairTornTail } from "../../src/core/session-loader.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { userMsg } from "../utilities.ts";

const temporaryDirectories: string[] = [];

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-session-loader-"));
	temporaryDirectories.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

const HEADER = '{"type":"session","version":3,"id":"abc","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n';
const MESSAGE =
	'{"type":"message","id":"1","parentId":null,"timestamp":"2025-01-01T00:00:01Z","message":{"role":"user","content":"hi","timestamp":1}}';
const FOREIGN =
	'{"type":"message","id":"foreign","parentId":null,"timestamp":"2025-01-01T00:00:02Z","message":{"role":"user","content":"foreign","timestamp":2}}';

describe("loadSessionFile torn-tail repair", () => {
	test("preserves a complete final record without a newline", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		writeFileSync(file, HEADER + MESSAGE);

		const result = loadSessionFile(file);
		expect(result.entries).toHaveLength(2);
		expect(result.malformedRecords).toBe(0);
		expect(result.needsRewrite).toBe(false);
		// The missing newline is appended; the complete record is kept, not moved aside.
		expect(readFileSync(file, "utf8")).toBe(`${HEADER}${MESSAGE}\n`);
		expect(readdirSync(dir).filter((name) => name.includes(".torn-"))).toHaveLength(0);
		expect(result.fileSize).toBe(Buffer.byteLength(`${HEADER}${MESSAGE}\n`, "utf8"));
	});

	test("backs up a torn tail before truncating it", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const torn = '{"type":"message","id":"1","parentId":';
		writeFileSync(file, HEADER + torn);

		const result = loadSessionFile(file);
		expect(result.entries).toHaveLength(1);
		expect(result.malformedRecords).toBe(1);
		expect(result.needsRewrite).toBe(true);
		// Only the header survives; the torn tail is gone from the session file.
		expect(readFileSync(file, "utf8")).toBe(HEADER);
		const tornFiles = readdirSync(dir).filter((name) => name.startsWith("s.jsonl.torn-"));
		expect(tornFiles).toHaveLength(1);
		expect(readFileSync(join(dir, tornFiles[0]), "utf8")).toBe(torn);
	});

	test("defers and retries the repair when the backup fails", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const torn = '{"type":"message"';
		writeFileSync(file, HEADER + torn);

		let backupAttempts = 0;
		const failed = loadSessionFile(file, {
			backupTornTail: () => {
				backupAttempts += 1;
				throw new Error("disk full");
			},
		});
		expect(failed.entries).toHaveLength(1);
		expect(failed.needsRewrite).toBe(false);
		// The backup failed, so the tail is left in place and nothing was truncated.
		expect(readFileSync(file, "utf8")).toBe(HEADER + torn);
		expect(readdirSync(dir).filter((name) => name.includes(".torn-"))).toHaveLength(0);
		expect(backupAttempts).toBe(1);

		// The next load retries the backup and completes the repair.
		const retried = loadSessionFile(file);
		expect(retried.entries).toHaveLength(1);
		expect(retried.needsRewrite).toBe(true);
		expect(readFileSync(file, "utf8")).toBe(HEADER);
		expect(readdirSync(dir).filter((name) => name.startsWith("s.jsonl.torn-"))).toHaveLength(1);
	});

	test("counts mid-file malformed lines without treating them as a torn tail", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const content = `${HEADER}not json\n${MESSAGE}\n`;
		writeFileSync(file, content);

		const result = loadSessionFile(file);
		expect(result.entries).toHaveLength(2);
		expect(result.malformedRecords).toBe(1);
		// A complete-but-malformed line is not a tail: nothing is truncated or rewritten.
		expect(result.needsRewrite).toBe(false);
		expect(readFileSync(file, "utf8")).toBe(content);
	});

	test("leaves a non-session file untouched", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const content = '{"type":"message","id":"1"}\n';
		writeFileSync(file, content);

		const result = loadSessionFile(file);
		expect(result.entries).toEqual([]);
		expect(readFileSync(file, "utf8")).toBe(content);
		expect(readdirSync(dir).filter((name) => name.includes(".torn-"))).toHaveLength(0);
	});

	test("loadEntriesFromFile returns only the entries", () => {
		const file = join(createTempDir(), "s.jsonl");
		writeFileSync(file, HEADER);
		expect(loadEntriesFromFile(file)).toHaveLength(1);
		expect(readFileSync(file, "utf8")).toBe(HEADER);
	});

	test("SessionManager reports malformed records and rewrites a clean file after a torn tail", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const torn = '{"type":"message"';
		writeFileSync(file, HEADER + torn);

		const session = SessionManager.open(file, dir);
		expect(session.getMalformedRecords()).toBe(1);
		// Only the header survived; the torn tail was backed up and the file was rewritten clean.
		expect(readFileSync(file, "utf8")).toBe(HEADER);
		expect(readdirSync(dir).filter((name) => name.startsWith("s.jsonl.torn-"))).toHaveLength(1);
	});
});

describe("session repair locking", () => {
	test("defers the repair when the file changes before the lock is acquired", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const torn = '{"type":"message"';
		writeFileSync(file, HEADER + torn);

		const result = loadSessionFile(file, {
			beforeRepair: () => {
				appendFileSync(file, `\n${FOREIGN}\n`);
			},
		});

		expect(result.deferredTornRepair).toBe(true);
		expect(result.needsRewrite).toBe(false);
		// The lock-time recheck refuses to truncate a file that changed after the read.
		expect(readFileSync(file, "utf8")).toContain('"id":"foreign"');
		const reloaded = loadSessionFile(file);
		expect(reloaded.entries.filter((entry) => entry.type === "message")).toHaveLength(1);
	});

	test("returns deferred when the session lock is held", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const content = `${HEADER}{"type":"message"`;
		writeFileSync(file, content);

		const release = lockfile.lockSync(file, { realpath: false });
		try {
			const result = loadSessionFile(file);
			expect(result.deferredTornRepair).toBe(true);
			expect(readFileSync(file, "utf8")).toBe(content);
			expect(() => repairTornTail(file)).toThrow();
		} finally {
			release();
		}
	});

	test("repairTornTail completes a record missing its newline without truncating", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		writeFileSync(file, HEADER + MESSAGE);

		const result = repairTornTail(file);

		expect(result.repaired).toBe(true);
		expect(result.fileSize).toBe(Buffer.byteLength(`${HEADER}${MESSAGE}\n`, "utf8"));
		// The exact post-repair state is the caller's rewrite baseline.
		expect(result.fileState?.size).toBe(Buffer.byteLength(`${HEADER}${MESSAGE}\n`, "utf8"));
		expect(result.contentHasher).toBeDefined();
		expect(readFileSync(file, "utf8")).toBe(`${HEADER}${MESSAGE}\n`);
		expect(readdirSync(dir).filter((name) => name.includes(".torn-"))).toHaveLength(0);
	});

	test("keeps a record appended during the initial repair", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		writeFileSync(file, `${HEADER}{"type":"message"`);

		const session = SessionManager.open(file, dir, undefined, undefined, {
			truncate: (_path, length) => {
				truncateSync(file, length);
				appendFileSync(file, `${FOREIGN}\n`);
			},
		});
		session.rewriteSessionFile();

		// The repair's exact size excludes the foreign append, so the rewrite adopts it.
		expect(readFileSync(file, "utf8")).toContain('"id":"foreign"');
	});

	test("keeps a record appended during a deferred repair", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		writeFileSync(file, `${HEADER}{"type":"message"`);
		let backupCalls = 0;

		const session = SessionManager.open(file, dir, undefined, undefined, {
			backupTornTail: (_path, tail) => {
				backupCalls += 1;
				if (backupCalls === 1) throw new Error("disk full");
				writeFileSync(`${file}.torn-recovered`, tail);
			},
			truncate: (_path, length) => {
				truncateSync(file, length);
				appendFileSync(file, `${FOREIGN}\n`);
			},
		});
		session.appendMessage(userMsg("ours"));
		session.rewriteSessionFile();

		const text = readFileSync(file, "utf8");
		expect(text).toContain('"id":"foreign"');
		expect(text).toContain('"content":"ours"');
	});
});

describe("rewrite never drops a deferred torn tail", () => {
	test("refuses the rewrite while the backup keeps failing and leaves every byte", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const torn = '{"type":"message"';
		writeFileSync(file, HEADER + torn);

		const session = SessionManager.open(file, dir, undefined, undefined, {
			backupTornTail: () => {
				throw new Error("disk full");
			},
		});
		expect(session.getMalformedRecords()).toBe(1);

		expect(() => session.rewriteSessionFile()).toThrow("disk full");
		// The rewrite was aborted; the raw tail is still on disk and nothing was moved aside.
		expect(readFileSync(file, "utf8")).toBe(HEADER + torn);
		expect(readdirSync(dir).filter((name) => name.includes(".torn-"))).toHaveLength(0);
	});

	test("repairs the tail once the backup succeeds and keeps the valid entries", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const torn = '{"type":"message"';
		writeFileSync(file, HEADER + torn);

		let backupFails = true;
		const session = SessionManager.open(file, dir, undefined, undefined, {
			backupTornTail: (_path, tail) => {
				if (backupFails) throw new Error("disk full");
				writeFileSync(`${file}.torn-recovered`, tail);
			},
		});

		backupFails = false;
		session.rewriteSessionFile();

		expect(readFileSync(file, "utf8")).toBe(HEADER);
		expect(readFileSync(`${file}.torn-recovered`, "utf8")).toBe(torn);
		expect(loadEntriesFromFile(file).filter((entry) => entry.type === "session")).toHaveLength(1);
	});

	test("adopts an external record and a torn tail appended before a rewrite", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const sentence = `{"type":"message","id":"ours","parentId":null,"timestamp":"2025-01-01T00:00:01Z","message":{"role":"user","content":"ours","timestamp":1}}\n`;
		writeFileSync(file, HEADER + sentence);

		const session = SessionManager.open(file, dir);
		// Another process appends a complete record and then a torn tail.
		const torn = '{"type":"message"';
		appendFileSync(file, `${FOREIGN}\n${torn}`);

		session.rewriteSessionFile();

		const entries = loadEntriesFromFile(file);
		expect(entries.filter((entry) => entry.type === "message")).toHaveLength(2);
		expect(readFileSync(file, "utf8")).toContain('"id":"foreign"');
		expect(readFileSync(file, "utf8")).toContain('"content":"ours"');
		const tornFiles = readdirSync(dir).filter((name) => name.startsWith("s.jsonl.torn-"));
		expect(tornFiles).toHaveLength(1);
		expect(readFileSync(join(dir, tornFiles[0]), "utf8")).toBe(torn);
	});

	test("migration aborts instead of dropping a deferred torn tail", () => {
		const dir = createTempDir();
		const file = join(dir, "legacy.jsonl");
		const torn = '{"type":"message"';
		// A v1 header (no version) forces migration, whose rewrite must not discard the tail.
		const legacy = '{"type":"session","id":"abc","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n';
		writeFileSync(file, legacy + torn);

		expect(() =>
			SessionManager.open(file, dir, undefined, undefined, {
				backupTornTail: () => {
					throw new Error("disk full");
				},
			}),
		).toThrow("disk full");
		expect(readFileSync(file, "utf8")).toBe(legacy + torn);
	});
});

describe("deferred torn-tail repair before append", () => {
	test("retries the repair before the next append", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const torn = '{"type":"message"';
		writeFileSync(file, HEADER + torn);

		let backupCalls = 0;
		const session = SessionManager.open(file, dir, undefined, undefined, {
			backupTornTail: (_path, tail) => {
				backupCalls += 1;
				if (backupCalls === 1) {
					throw new Error("disk full");
				}
				writeFileSync(`${file}.torn-recovered`, tail);
			},
		});

		session.appendMessage(userMsg("after repair"));

		// The append retried the backup (which recovered), then wrote the record.
		expect(backupCalls).toBe(2);
		const reloaded = loadSessionFile(file);
		expect(reloaded.entries.filter((entry) => entry.type === "message")).toHaveLength(1);
		expect(readFileSync(`${file}.torn-recovered`, "utf8")).toBe(torn);
	});

	test("updates the loaded size after a deferred repair truncates the tail", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const torn = '{"type":"message"';
		writeFileSync(file, HEADER + torn);

		let backupCalls = 0;
		let statCalls = 0;
		const session = SessionManager.open(
			file,
			dir,
			undefined,
			{
				statSize: (path) => {
					statCalls += 1;
					return statSync(path).size;
				},
			},
			{
				backupTornTail: (_path, tail) => {
					backupCalls += 1;
					if (backupCalls === 1) throw new Error("disk full");
					writeFileSync(`${file}.torn-recovered`, tail);
				},
			},
		);

		// The deferred repair runs before the append and truncates the torn tail.
		session.appendMessage(userMsg("after repair"));
		expect(backupCalls).toBe(2);

		session.rewriteSessionFile();
		// The rewrite must publish on the first CAS: a stale loadedFileSize forces a mismatch retry.
		expect(statCalls).toBe(1);
		const reloaded = loadSessionFile(file);
		expect(reloaded.entries.filter((entry) => entry.type === "message")).toHaveLength(1);
		expect(readFileSync(`${file}.torn-recovered`, "utf8")).toBe(torn);
	});

	test("keeps externally appended records when the deferred repair finds a clean file", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const torn = '{"type":"message"';
		writeFileSync(file, HEADER + torn);

		const session = SessionManager.open(file, dir, undefined, undefined, {
			backupTornTail: () => {
				throw new Error("disk full");
			},
		});

		// Another process closes the torn tail with a newline and appends its own record.
		const external =
			'{"type":"message","id":"external","parentId":null,"timestamp":"2025-01-01T00:00:02Z","message":{"role":"user","content":"external","timestamp":2}}';
		writeFileSync(file, `${HEADER}${torn}\n${external}\n`);

		session.appendMessage(userMsg("ours"));
		session.rewriteSessionFile();

		// The deferred repair returned false, so the rewrite must detect the foreign records and adopt
		// them instead of trusting a loadedFileSize that never included them.
		const text = readFileSync(file, "utf8");
		expect(text).toContain('"content":"ours"');
		expect(text).toContain('"content":"external"');
	});

	test("fails the append when the deferred repair keeps failing", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const torn = '{"type":"message"';
		writeFileSync(file, HEADER + torn);

		const session = SessionManager.open(file, dir, undefined, undefined, {
			backupTornTail: () => {
				throw new Error("disk full");
			},
		});

		expect(() => session.appendMessage(userMsg("lost"))).toThrow("disk full");
		// Nothing was written: the torn tail is still there and no record was appended.
		expect(readFileSync(file, "utf8")).toBe(HEADER + torn);
	});
});
