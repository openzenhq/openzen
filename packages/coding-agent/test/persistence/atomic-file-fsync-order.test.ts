import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";

const fsProbe = vi.hoisted(() => ({
	events: [] as Array<{ op: string; path?: string; target?: string; isDirectory?: boolean }>,
}));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		openSync: (...args: Parameters<typeof actual.openSync>) => {
			const fd = actual.openSync(...args);
			fsProbe.events.push({
				op: "open",
				path: String(args[0]),
				isDirectory: actual.fstatSync(fd).isDirectory(),
			});
			return fd;
		},
		writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
			fsProbe.events.push({ op: "write" });
			return actual.writeFileSync(...args);
		},
		fsyncSync: (fd: number) => {
			fsProbe.events.push({ op: "fsync", isDirectory: actual.fstatSync(fd).isDirectory() });
			actual.fsyncSync(fd);
		},
		chmodSync: (...args: Parameters<typeof actual.chmodSync>) => {
			fsProbe.events.push({ op: "chmod", path: String(args[0]) });
			actual.chmodSync(...args);
		},
		renameSync: (...args: Parameters<typeof actual.renameSync>) => {
			fsProbe.events.push({ op: "rename", path: String(args[0]), target: String(args[1]) });
			actual.renameSync(...args);
		},
	};
});

import { writeFileAtomicallySync } from "../../src/utils/atomic-file.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
	fsProbe.events.length = 0;
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-atomic-order-"));
	temporaryDirectories.push(dir);
	return dir;
}

describe("atomic publish fsync order", () => {
	test("fsyncs the staged file before rename and the parent directory after (POSIX)", () => {
		const dir = createTempDir();
		const path = join(dir, "file.txt");
		fsProbe.events.length = 0;

		writeFileAtomicallySync(path, "content");

		const events = fsProbe.events;
		const openTemp = events.findIndex((event) => event.op === "open" && event.path?.endsWith(".tmp"));
		const write = events.findIndex((event) => event.op === "write");
		const fsyncTemp = events.findIndex((event) => event.op === "fsync" && event.isDirectory === false);
		const chmod = events.findIndex((event) => event.op === "chmod");
		const rename = events.findIndex((event) => event.op === "rename");
		expect(openTemp).toBeGreaterThanOrEqual(0);
		expect(write).toBeGreaterThan(openTemp);
		expect(fsyncTemp).toBeGreaterThan(write);
		expect(chmod).toBeGreaterThan(fsyncTemp);
		expect(rename).toBeGreaterThan(chmod);
		expect(events[rename]?.target).toBe(path);
		expect(readFileSync(path, "utf8")).toBe("content");

		if (process.platform === "win32") {
			// Windows cannot open a directory for fsync; the rename is the platform limit.
			expect(events.some((event) => event.op === "fsync" && event.isDirectory === true)).toBe(false);
		} else {
			const parentFsync = events.findIndex(
				(event, index) => index > rename && event.op === "fsync" && event.isDirectory === true,
			);
			expect(parentFsync).toBeGreaterThan(rename);
		}
	});
});
