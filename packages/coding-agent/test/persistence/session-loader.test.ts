import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { loadEntriesFromFile, loadSessionFile } from "../../src/core/session-loader.ts";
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
