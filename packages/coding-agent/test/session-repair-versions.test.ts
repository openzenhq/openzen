import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";
import { CURRENT_SESSION_VERSION } from "../src/core/session-versions.ts";

const temporaryDirectories: string[] = [];

function createFile(content: string): { directory: string; file: string } {
	const directory = mkdtempSync(join(tmpdir(), "openzen-session-repair-"));
	temporaryDirectories.push(directory);
	const file = join(directory, "session.jsonl");
	writeFileSync(file, content);
	return { directory, file };
}

function record(value: unknown): string {
	return `${JSON.stringify(value)}\n`;
}

function fileRecords(file: string): Array<Record<string, unknown>> {
	return readFileSync(file, "utf-8")
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function header(version: number | undefined, id: string): Record<string, unknown> {
	return {
		type: "session",
		...(version === undefined ? {} : { version }),
		id,
		timestamp: "2025-01-01T00:00:00.000Z",
		cwd: "/tmp",
	};
}

function userMessage(content: string): Record<string, unknown> {
	return { type: "message", timestamp: "2025-01-01T00:00:01.000Z", message: { role: "user", content, timestamp: 1 } };
}

function pinMtime(file: string): void {
	utimesSync(file, 1_000, 1_000);
}

function expectLinearIndex(file: string): void {
	const records = fileRecords(file);
	expect(records[0]?.version).toBe(CURRENT_SESSION_VERSION);
	const entries = records.slice(1);
	const ids = new Set<string>();
	let previousId: string | null = null;
	for (const entry of entries) {
		expect(typeof entry.id).toBe("string");
		expect((entry.id as string).length).toBeGreaterThan(0);
		expect(ids.has(entry.id as string)).toBe(false);
		ids.add(entry.id as string);
		expect(entry.parentId).toBe(previousId);
		previousId = entry.id as string;
	}
	expect(readFileSync(file, "utf-8").endsWith("\n")).toBe(true);
}

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

describe("session version repair", () => {
	it("migrates a v1 session and rewrites it once", () => {
		const { directory, file } = createFile(
			record(header(undefined, "v1")) + record(userMessage("a")) + record(userMessage("b")),
		);

		const session = SessionManager.open(file, directory);

		expect(session.getHeader()?.version).toBe(CURRENT_SESSION_VERSION);
		expect(session.getEntries()).toHaveLength(2);
		expectLinearIndex(file);

		pinMtime(file);
		const bytes = readFileSync(file, "utf-8");
		SessionManager.open(file, directory);
		expect(readFileSync(file, "utf-8")).toBe(bytes);
		expect(statSync(file).mtimeMs).toBe(1_000_000);
	});

	it("migrates a v2 session and renames hookMessage roles", () => {
		const hookMessage = {
			type: "message",
			id: "a",
			parentId: null,
			timestamp: "2025-01-01T00:00:01.000Z",
			message: { role: "hookMessage", content: "old", timestamp: 1 },
		};
		const next = {
			type: "message",
			id: "b",
			parentId: "a",
			timestamp: "2025-01-01T00:00:02.000Z",
			message: { role: "user", content: "next", timestamp: 2 },
		};
		const { directory, file } = createFile(record(header(2, "v2")) + record(hookMessage) + record(next));

		SessionManager.open(file, directory);

		const records = fileRecords(file);
		expect(records[0]?.version).toBe(CURRENT_SESSION_VERSION);
		expect((records[1]?.message as { role: string }).role).toBe("custom");
		expectLinearIndex(file);
	});

	it("repairs a v3 header whose entries were written without ids", () => {
		const { directory, file } = createFile(
			record(header(3, "unindexed")) + record(userMessage("a")) + record(userMessage("b")),
		);

		const session = SessionManager.open(file, directory);

		expect(session.getHeader()?.version).toBe(CURRENT_SESSION_VERSION);
		expect(session.getEntries().every((entry) => typeof entry.id === "string")).toBe(true);
		expectLinearIndex(file);

		pinMtime(file);
		const bytes = readFileSync(file, "utf-8");
		SessionManager.open(file, directory);
		expect(readFileSync(file, "utf-8")).toBe(bytes);
		expect(statSync(file).mtimeMs).toBe(1_000_000);
	});

	it("converts firstKeptEntryIndex while repairing an unindexed current version", () => {
		const compaction = {
			type: "compaction",
			timestamp: "2025-01-01T00:00:02.000Z",
			summary: "summary",
			firstKeptEntryIndex: 1,
			tokensBefore: 10,
		};
		const { directory, file } = createFile(
			record(header(3, "unindexed-compaction")) + record(userMessage("kept")) + record(compaction),
		);

		const session = SessionManager.open(file, directory);

		const entries = session.getEntries();
		const message = entries.find((entry) => entry.type === "message");
		const migrated = entries.find((entry) => entry.type === "compaction");
		expect(message).toBeDefined();
		expect(migrated?.type === "compaction" ? migrated.firstKeptEntryId : undefined).toBe(message?.id);
		const rawEntries = entries as unknown as Array<Record<string, unknown>>;
		expect(rawEntries.some((entry) => "firstKeptEntryIndex" in entry)).toBe(false);
		expectLinearIndex(file);
	});

	it("backs up and truncates a torn tail while keeping every complete record", () => {
		const torn = '{"type":"message","id":"torn';
		const { directory, file } = createFile(record(header(3, "torn")) + record(userMessage("kept")) + torn);

		const session = SessionManager.open(file, directory);

		expect(session.getMalformedRecords()).toBe(1);
		expect(session.getEntries()).toHaveLength(1);
		const tornFiles = readdirSync(directory).filter((name) => name.startsWith("session.jsonl.torn-"));
		expect(tornFiles).toHaveLength(1);
		expect(readFileSync(join(directory, tornFiles[0]), "utf-8")).toBe(torn);
		const records = fileRecords(file);
		expect(records[0]).toEqual(header(3, "torn"));
		expect(records[1]).toMatchObject({ type: "message", message: { role: "user", content: "kept" } });
		expect(records[1]?.id).toBeTypeOf("string");
		expectLinearIndex(file);
	});

	it("repairs an unindexed current-version session with a torn tail in one pass", () => {
		const torn = '{"type":"message","id":"torn';
		const { directory, file } = createFile(record(header(3, "both")) + record(userMessage("kept")) + torn);

		const session = SessionManager.open(file, directory);

		expect(session.getMalformedRecords()).toBe(1);
		expect(session.getEntries()).toHaveLength(1);
		expect(session.getEntries()[0]?.id).toBeTypeOf("string");
		expect(readdirSync(directory).some((name) => name.startsWith("session.jsonl.torn-"))).toBe(true);
		expectLinearIndex(file);
	});

	it("does not rewrite a valid current-version session", () => {
		const indexed = { ...userMessage("kept"), id: "a", parentId: null };
		const { directory, file } = createFile(record(header(3, "valid")) + record(indexed));
		pinMtime(file);
		const bytes = readFileSync(file, "utf-8");

		SessionManager.open(file, directory);

		expect(readFileSync(file, "utf-8")).toBe(bytes);
		expect(statSync(file).mtimeMs).toBe(1_000_000);
	});
});
