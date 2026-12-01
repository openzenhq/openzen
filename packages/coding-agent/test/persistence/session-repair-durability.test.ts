import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { repairTornTail } from "../../src/core/session-loader.ts";

// Count fsyncs and shorten writes so the repair path's durability and partial-write handling are
// observable without a platform-specific filesystem.
const fsProbe = vi.hoisted(() => ({ countFsync: false, fsyncCalls: 0, shortWrites: false }));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		fsyncSync: (...args: Parameters<typeof actual.fsyncSync>) => {
			if (fsProbe.countFsync) fsProbe.fsyncCalls += 1;
			return actual.fsyncSync(...args);
		},
		writeSync: ((
			fd: number,
			buffer: Uint8Array,
			offset?: number | null,
			length?: number | null,
			position?: number | null,
		) => {
			if (!fsProbe.shortWrites) return actual.writeSync(fd, buffer, offset, length, position);
			const start = offset ?? 0;
			const remaining = length ?? buffer.length - start;
			const progress = Math.max(1, Math.ceil(remaining / 2));
			return actual.writeSync(fd, buffer, start, progress, position ?? null);
		}) as typeof actual.writeSync,
	};
});

const temporaryDirectories: string[] = [];

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-session-repair-durability-"));
	temporaryDirectories.push(dir);
	return dir;
}

afterEach(() => {
	fsProbe.countFsync = false;
	fsProbe.fsyncCalls = 0;
	fsProbe.shortWrites = false;
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

const HEADER = '{"type":"session","version":3,"id":"abc","timestamp":"2025-01-01T00:00:00Z","cwd":"/tmp"}\n';
const MESSAGE =
	'{"type":"message","id":"1","parentId":null,"timestamp":"2025-01-01T00:00:01Z","message":{"role":"user","content":"hi","timestamp":1}}';

describe("torn-tail repair durability", () => {
	test("fsyncs the newline completion before returning", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		writeFileSync(file, HEADER + MESSAGE);

		fsProbe.countFsync = true;
		const result = repairTornTail(file);

		expect(result.repaired).toBe(true);
		expect(readFileSync(file, "utf8")).toBe(`${HEADER}${MESSAGE}\n`);
		// The truncate path already fsynced; the newline path must be durable too.
		expect(fsProbe.fsyncCalls).toBeGreaterThanOrEqual(1);
	});

	test("backs up the whole torn tail when writeSync makes partial progress", () => {
		const dir = createTempDir();
		const file = join(dir, "s.jsonl");
		const torn = '{"type":"message","id":"1","parentId":';
		writeFileSync(file, HEADER + torn);

		fsProbe.shortWrites = true;
		const result = repairTornTail(file);
		fsProbe.shortWrites = false;

		expect(result.repaired).toBe(true);
		const tornFiles = readdirSync(dir).filter((name) => name.startsWith("s.jsonl.torn-"));
		expect(tornFiles).toHaveLength(1);
		expect(readFileSync(join(dir, tornFiles[0]), "utf8")).toBe(torn);
		expect(readFileSync(file, "utf8")).toBe(HEADER);
	});
});
