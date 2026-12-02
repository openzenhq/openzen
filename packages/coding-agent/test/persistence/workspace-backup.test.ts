import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { readFile as fsReadFile, writeFile as fsWriteFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { getAgentDir } from "../../src/config.ts";
import { createEditTool } from "../../src/core/tools/edit.ts";
import { createWriteTool } from "../../src/core/tools/write.ts";
import {
	DEFAULT_BACKUP_MAX_BYTES,
	formatWorkspaceRecoveryNotice,
	type InPlaceWriteHandle,
	WorkspaceBackupStore,
	writeFileInPlace,
} from "../../src/core/workspace-backup.ts";
import { createHarness } from "../test-harness.ts";

const temporaryDirectories: string[] = [];

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-workspace-backup-"));
	temporaryDirectories.push(dir);
	return dir;
}

afterEach(() => {
	vi.restoreAllMocks();
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function hashOf(content: string): string {
	return createHash("sha256").update(content).digest("hex");
}

function backupRoot(agentDir: string, sessionId = "s1"): string {
	return join(agentDir, "workspace-backups", sessionId);
}

function blobDir(agentDir: string, sessionId = "s1"): string {
	return join(backupRoot(agentDir, sessionId), "blobs");
}

function journalLines(agentDir: string, sessionId = "s1"): string[] {
	const path = join(backupRoot(agentDir, sessionId), "journal.jsonl");
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim());
}

describe("WorkspaceBackupStore", () => {
	test("snapshots content to a hash-named blob and a journal entry", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		const target = join(workspace, "f.txt");

		store.snapshot(target, Buffer.from("old content"));

		expect(readFileSync(join(blobDir(agent), `${hashOf("old content")}.bak`), "utf8")).toBe("old content");
		const lines = journalLines(agent);
		expect(lines).toHaveLength(1);
		expect(JSON.parse(lines[0]).target).toBe(target);
	});

	test("deduplicates identical content by hash across targets", () => {
		const agent = createTempDir();
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });

		store.snapshot(join(createTempDir(), "a.txt"), Buffer.from("same"));
		store.snapshot(join(createTempDir(), "b.txt"), Buffer.from("same"));

		expect(readdirSync(blobDir(agent))).toHaveLength(1);
		expect(journalLines(agent)).toHaveLength(2);
	});

	test("repairs a truncated existing blob before appending the journal", () => {
		const agent = createTempDir();
		const target = join(createTempDir(), "f.txt");
		const content = Buffer.from("complete backup content");
		const blobPath = join(blobDir(agent), `${hashOf(content.toString())}.bak`);
		mkdirSync(blobDir(agent), { recursive: true });
		writeFileSync(blobPath, "trunc");

		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		store.snapshot(target, content);

		// A blob left truncated by an earlier crash is rewritten atomically, so the journal never
		// points at an incomplete backup.
		expect(readFileSync(blobPath)).toEqual(content);
		expect(journalLines(agent)).toHaveLength(1);
		expect(readdirSync(blobDir(agent))).toEqual([`${hashOf(content.toString())}.bak`]);
	});

	test("flags an interrupted in-place write as a recovery candidate", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const target = join(workspace, "f.txt");
		writeFileSync(target, "before");
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });

		store.snapshotFromDisk(target);
		// The process dies after the snapshot but before the write completes.
		writeFileSync(target, "par");

		const candidates = store.listRecoveryCandidates();
		expect(candidates).toHaveLength(1);
		expect(candidates[0]).toEqual({
			targetPath: target,
			backupPath: join(blobDir(agent), `${hashOf("before")}.bak`),
			reason: "interrupted-write",
		});
	});

	test("does not flag a completed in-place write", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const target = join(workspace, "f.txt");
		writeFileSync(target, "before");
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });

		store.snapshotFromDisk(target);
		writeFileSync(target, "after");
		store.markComplete(target);

		expect(store.listRecoveryCandidates()).toEqual([]);
	});

	test("reports only the interrupted target when another write completed", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const done = join(workspace, "done.txt");
		const interrupted = join(workspace, "interrupted.txt");
		writeFileSync(done, "done before");
		writeFileSync(interrupted, "interrupted before");
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });

		store.snapshotFromDisk(done);
		store.snapshotFromDisk(interrupted);
		writeFileSync(done, "done after");
		writeFileSync(interrupted, "par");
		store.markComplete(done);

		const candidates = store.listRecoveryCandidates();
		expect(candidates).toHaveLength(1);
		expect(candidates[0].targetPath).toBe(interrupted);
		expect(candidates[0].reason).toBe("interrupted-write");
	});

	test("uses the begin hash for an interrupted write after a stale complete", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const target = join(workspace, "f.txt");
		writeFileSync(target, "par");
		const root = join(agent, "workspace-backups", "s1");
		mkdirSync(root, { recursive: true });
		const firstHash = hashOf("first");
		const secondHash = hashOf("second");
		const lines = [
			{ kind: "begin", target, hash: firstHash, size: 5, atMs: 100 },
			{ kind: "complete", target, hash: firstHash, atMs: 110 },
			{ kind: "begin", target, hash: secondHash, size: 6, atMs: 120 },
			{ kind: "complete", target, hash: firstHash, atMs: 130 },
		];
		writeFileSync(join(root, "journal.jsonl"), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });

		// The trailing complete belongs to the older write; recovery must point at the blob the
		// interrupted begin started from.
		expect(store.listRecoveryCandidates()).toEqual([
			{
				targetPath: target,
				backupPath: join(root, "blobs", `${secondHash}.bak`),
				reason: "interrupted-write",
			},
		]);
	});

	test("does not complete a begin with an older complete of the same hash", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const target = join(workspace, "f.txt");
		writeFileSync(target, "par");
		const root = join(agent, "workspace-backups", "s1");
		mkdirSync(root, { recursive: true });
		const hash = hashOf("content");
		const lines = [
			{ kind: "begin", target, hash, size: 7, atMs: 200 },
			{ kind: "complete", target, hash, atMs: 100 },
		];
		writeFileSync(join(root, "journal.jsonl"), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });

		expect(store.listRecoveryCandidates()).toEqual([
			{
				targetPath: target,
				backupPath: join(root, "blobs", `${hash}.bak`),
				reason: "interrupted-write",
			},
		]);
	});

	test("reopens the snapshot window after a completed write", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const target = join(workspace, "f.txt");
		writeFileSync(target, "v1");
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });

		store.snapshotFromDisk(target);
		writeFileSync(target, "v2");
		store.markComplete(target);
		// The next write in the same turn snapshots the content the completed write produced.
		store.snapshotFromDisk(target);
		// The second write dies before it can be marked complete.
		writeFileSync(target, "v2-par");

		expect(store.listRecoveryCandidates()).toEqual([
			{
				targetPath: target,
				backupPath: join(blobDir(agent), `${hashOf("v2")}.bak`),
				reason: "interrupted-write",
			},
		]);
		expect(journalLines(agent).map((line) => JSON.parse(line).kind)).toEqual(["begin", "complete", "begin"]);
	});

	test("treats legacy journal lines without a kind as completed snapshots", () => {
		const agent = createTempDir();
		const workspace = createTempDir();
		const target = join(workspace, "f.txt");
		writeFileSync(target, "current");
		const root = join(agent, "workspace-backups", "s1");
		mkdirSync(join(root, "blobs"), { recursive: true });
		const hash = hashOf("older backup");
		const blobPath = join(root, "blobs", `${hash}.bak`);
		writeFileSync(blobPath, "older backup");
		writeFileSync(join(root, "journal.jsonl"), `${JSON.stringify({ target, hash, size: 12, atMs: Date.now() })}\n`);
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });

		// A journal written before kinds existed describes a completed snapshot, not a partial write.
		expect(store.listRecoveryCandidates()).toEqual([]);

		rmSync(target);
		expect(store.listRecoveryCandidates()).toEqual([
			{ targetPath: target, backupPath: blobPath, reason: "missing-target" },
		]);

		writeFileSync(target, "current");
		const past = new Date(Date.now() - 60_000);
		utimesSync(target, past, past);
		expect(store.listRecoveryCandidates()).toEqual([
			{ targetPath: target, backupPath: blobPath, reason: "newer-backup" },
		]);
	});

	test("snapshots a given file at most once per turn", () => {
		const agent = createTempDir();
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		const target = join(createTempDir(), "f.txt");

		store.snapshot(target, Buffer.from("v1"));
		store.snapshot(target, Buffer.from("v2"));
		expect(journalLines(agent)).toHaveLength(1);

		store.resetTurn();
		store.snapshot(target, Buffer.from("v3"));
		expect(journalLines(agent)).toHaveLength(2);
	});

	test("skips oversized content with a warning and no blob", () => {
		const agent = createTempDir();
		const warnings: string[] = [];
		const store = new WorkspaceBackupStore({
			agentDir: agent,
			sessionId: "s1",
			maxBytes: 10,
			onWarning: (message) => warnings.push(message),
		});

		store.snapshot(join(createTempDir(), "big.txt"), Buffer.alloc(11));

		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("10-byte threshold");
		expect(existsSync(blobDir(agent))).toBe(false);
		expect(journalLines(agent)).toHaveLength(0);
	});

	test("listRecoveryCandidates flags a missing target", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		const target = join(workspace, "never-created.txt");

		store.snapshot(target, Buffer.from("data"));

		const candidates = store.listRecoveryCandidates();
		expect(candidates).toHaveLength(1);
		expect(candidates[0].reason).toBe("missing-target");
		expect(candidates[0].backupPath).toBe(join(blobDir(agent), `${hashOf("data")}.bak`));
	});

	test("listRecoveryCandidates does not report a non-ENOENT stat failure as a missing target", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const target = join(workspace, "f.txt");
		const warnings: string[] = [];
		const store = new WorkspaceBackupStore({
			agentDir: agent,
			sessionId: "s1",
			onWarning: (message) => warnings.push(message),
			statFile: (path) => {
				if (path === target) {
					const error = new Error("access denied") as NodeJS.ErrnoException;
					error.code = "EACCES";
					throw error;
				}
				return statSync(path);
			},
		});
		store.snapshot(target, Buffer.from("data"));

		// A permission problem must not make the file look deleted to the recovery prompt.
		expect(store.listRecoveryCandidates()).toEqual([]);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("Could not inspect workspace backup target");
	});

	test("listRecoveryCandidates flags a backup newer than its target", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		const target = join(workspace, "f.txt");
		writeFileSync(target, "current");

		store.snapshot(target, Buffer.from("backup"));
		store.markComplete(target);
		const past = new Date(Date.now() - 60_000);
		utimesSync(target, past, past);

		const candidates = store.listRecoveryCandidates();
		expect(candidates).toHaveLength(1);
		expect(candidates[0].reason).toBe("newer-backup");
	});

	test("listRecoveryCandidates ignores a target newer than its backup", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		const target = join(workspace, "f.txt");
		writeFileSync(target, "current");

		store.snapshot(target, Buffer.from("backup"));
		store.markComplete(target);

		expect(store.listRecoveryCandidates()).toHaveLength(0);
	});

	test("listRecoveryCandidates keeps the latest backup per target", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		const target = join(workspace, "f.txt");
		writeFileSync(target, "current");

		store.snapshot(target, Buffer.from("v1"));
		store.markComplete(target);
		store.resetTurn();
		store.snapshot(target, Buffer.from("v2-latest"));
		store.markComplete(target);
		const past = new Date(Date.now() - 60_000);
		utimesSync(target, past, past);

		const candidates = store.listRecoveryCandidates();
		expect(candidates).toHaveLength(1);
		expect(readFileSync(candidates[0].backupPath, "utf8")).toBe("v2-latest");
	});

	test("keeps an unsafe session id inside the agent dir", () => {
		const agent = createTempDir();
		const workspace = createTempDir();
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "../escape" });

		store.snapshot(join(workspace, "f.txt"), Buffer.from("content"));

		// A header id loaded from a session file can be arbitrary, so it is encoded instead of used
		// as a path component: the backup stays under workspace-backups/.
		const entries = readdirSync(join(agent, "workspace-backups"));
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatch(/^unsafe-[0-9a-f]{64}$/);
		expect(existsSync(join(agent, "escape"))).toBe(false);
		expect(existsSync(join(agent, "..", "escape"))).toBe(false);
	});

	// POSIX mode bits; Windows uses ACLs and does not expose these modes.
	test.skipIf(process.platform === "win32")("creates backup directories 0700 and files 0600", () => {
		const agent = createTempDir();
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });

		store.snapshot(join(createTempDir(), "f.txt"), Buffer.from("secret"));

		expect(statSync(backupRoot(agent)).mode & 0o777).toBe(0o700);
		expect(statSync(blobDir(agent)).mode & 0o777).toBe(0o700);
		expect(statSync(join(backupRoot(agent), "journal.jsonl")).mode & 0o777).toBe(0o600);
		expect(statSync(join(blobDir(agent), `${hashOf("secret")}.bak`)).mode & 0o777).toBe(0o600);
	});
});

describe("formatWorkspaceRecoveryNotice", () => {
	test("lists each candidate with its target, reason, and backup path", () => {
		const notice = formatWorkspaceRecoveryNotice([
			{ targetPath: "/work/f.txt", backupPath: "/agent/blobs/abc.bak", reason: "missing-target" },
			{ targetPath: "/work/g.txt", backupPath: "/agent/blobs/def.bak", reason: "newer-backup" },
			{ targetPath: "/work/h.txt", backupPath: "/agent/blobs/ghi.bak", reason: "interrupted-write" },
		]);

		expect(notice).toContain("were not restored automatically");
		expect(notice).toContain("- /work/f.txt (missing-target): backup at /agent/blobs/abc.bak");
		expect(notice).toContain("- /work/g.txt (newer-backup): backup at /agent/blobs/def.bak");
		expect(notice).toContain("- /work/h.txt (interrupted-write): backup at /agent/blobs/ghi.bak");
	});

	test("returns undefined when there is nothing to report", () => {
		expect(formatWorkspaceRecoveryNotice([])).toBeUndefined();
	});
});

describe("writeFileInPlace", () => {
	test("shrinks and grows content in place", async () => {
		const dir = createTempDir();
		const file = join(dir, "f.txt");
		writeFileSync(file, "long original content");

		await writeFileInPlace(file, "short");
		expect(readFileSync(file, "utf8")).toBe("short");

		await writeFileInPlace(file, "now this is much longer than before");
		expect(readFileSync(file, "utf8")).toBe("now this is much longer than before");
	});

	test("creates a new file when it does not exist", async () => {
		const dir = createTempDir();
		const file = join(dir, "new.txt");
		await writeFileInPlace(file, "created");
		expect(readFileSync(file, "utf8")).toBe("created");
	});

	// Windows inode numbers are not a reliable identity signal; writeFileInPlace still avoids rename.
	test.skipIf(process.platform === "win32")("preserves the inode across an overwrite", async () => {
		const dir = createTempDir();
		const file = join(dir, "f.txt");
		writeFileSync(file, "original");
		const before = statSync(file).ino;

		await writeFileInPlace(file, "replacement");

		expect(statSync(file).ino).toBe(before);
	});
});

describe("writeFileInPlace short writes", () => {
	function createHandle(chunks: number[], initial: string) {
		const state = {
			buffer: Buffer.from(initial, "utf8"),
			truncateCalls: 0,
			syncCalls: 0,
			closeCalls: 0,
		};
		let writes = 0;
		const handle: InPlaceWriteHandle = {
			async write(chunk, offset, length, position) {
				const requested = chunks[writes] ?? length;
				writes += 1;
				const size = Math.min(requested, length);
				if (position + size > state.buffer.length) {
					state.buffer = Buffer.concat([state.buffer, Buffer.alloc(position + size - state.buffer.length)]);
				}
				chunk.copy(state.buffer, position, offset, offset + size);
				return { bytesWritten: size };
			},
			async truncate(length) {
				state.truncateCalls += 1;
				state.buffer = state.buffer.subarray(0, length);
			},
			async sync() {
				state.syncCalls += 1;
			},
			async close() {
				state.closeCalls += 1;
			},
		};
		return { handle, state };
	}

	test("writes every byte when the handle accepts short writes", async () => {
		const { handle, state } = createHandle([1, 2, 1, 3], "old content that is longer");

		await writeFileInPlace("unused", "abcdefghij", { open: async () => handle });

		// A single write() may accept fewer bytes; the remainder must not be left as zero padding.
		expect(state.buffer.toString("utf8")).toBe("abcdefghij");
		expect(state.truncateCalls).toBe(1);
		expect(state.syncCalls).toBe(1);
		expect(state.closeCalls).toBe(1);
	});

	test("throws without truncating when a write makes no progress", async () => {
		const { handle, state } = createHandle([1, 0], "old");

		await expect(writeFileInPlace("unused", "abcdef", { open: async () => handle })).rejects.toThrow(
			/made no progress/,
		);
		expect(state.truncateCalls).toBe(0);
		expect(state.syncCalls).toBe(0);
		expect(state.closeCalls).toBe(1);
	});
});

describe("write tool workspace backup", () => {
	test("snapshots the previous content before an in-place write", async () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const file = join(workspace, "f.txt");
		writeFileSync(file, "old");

		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		const tool = createWriteTool(workspace, { backupStore: store });

		await tool.execute("id", { path: "f.txt", content: "new" });

		expect(readFileSync(file, "utf8")).toBe("new");
		expect(readFileSync(join(blobDir(agent), `${hashOf("old")}.bak`), "utf8")).toBe("old");
		expect(journalLines(agent).map((line) => JSON.parse(line).kind)).toEqual(["begin", "complete"]);
	});

	test("does not record completion when the write fails", async () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const file = join(workspace, "f.txt");
		writeFileSync(file, "old");

		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		const tool = createWriteTool(workspace, {
			backupStore: store,
			operations: {
				mkdir: async () => {},
				writeFile: async () => {
					throw new Error("disk full");
				},
			},
		});

		await expect(tool.execute("id", { path: "f.txt", content: "new" })).rejects.toThrow("disk full");
		expect(readFileSync(file, "utf8")).toBe("old");
		expect(journalLines(agent).map((line) => JSON.parse(line).kind)).toEqual(["begin"]);
	});

	test("aborts the write when the backup fails", async () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const file = join(workspace, "f.txt");
		writeFileSync(file, "old");

		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		vi.spyOn(store, "snapshotFromDisk").mockImplementation(() => {
			throw new Error("disk full");
		});
		const tool = createWriteTool(workspace, { backupStore: store });

		await expect(tool.execute("id", { path: "f.txt", content: "new" })).rejects.toThrow(
			"Could not back up f.txt before writing",
		);
		expect(readFileSync(file, "utf8")).toBe("old");
	});
});

describe("edit tool workspace safety", () => {
	test("snapshots the pre-edit content and writes in place", async () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const file = join(workspace, "f.txt");
		writeFileSync(file, "a\nb\n");

		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		const tool = createEditTool(workspace, { backupStore: store });

		await tool.execute("id", { path: "f.txt", edits: [{ oldText: "b", newText: "B" }] });

		expect(readFileSync(file, "utf8")).toBe("a\nB\n");
		expect(readFileSync(join(blobDir(agent), `${hashOf("a\nb\n")}.bak`), "utf8")).toBe("a\nb\n");
		expect(journalLines(agent).map((line) => JSON.parse(line).kind)).toEqual(["begin", "complete"]);
	});

	test("does not record completion when the edit write fails", async () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const file = join(workspace, "f.txt");
		writeFileSync(file, "a\nb\n");

		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		const tool = createEditTool(workspace, {
			backupStore: store,
			operations: {
				access: async () => {},
				readFile: async (path) => readFileSync(path),
				writeFile: async () => {
					throw new Error("disk full");
				},
			},
		});

		await expect(tool.execute("id", { path: "f.txt", edits: [{ oldText: "b", newText: "B" }] })).rejects.toThrow(
			"disk full",
		);
		expect(readFileSync(file, "utf8")).toBe("a\nb\n");
		expect(journalLines(agent).map((line) => JSON.parse(line).kind)).toEqual(["begin"]);
	});

	test("rejects an edit when the file changed since it was read", async () => {
		const workspace = createTempDir();
		const file = join(workspace, "f.txt");
		writeFileSync(file, "a\nb\n");

		let writeCalls = 0;
		const tool = createEditTool(workspace, {
			operations: {
				access: async () => {},
				readFile: async (path) => {
					const original = await fsReadFile(path);
					// Simulate an external modification between read and write (different size).
					await fsWriteFile(path, "external longer change\n");
					return original;
				},
				writeFile: async () => {
					writeCalls += 1;
				},
			},
		});

		await expect(tool.execute("id", { path: "f.txt", edits: [{ oldText: "b", newText: "B" }] })).rejects.toThrow(
			"modified since it was read",
		);
		expect(writeCalls).toBe(0);
	});

	test("aborts the edit when the backup fails", async () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const file = join(workspace, "f.txt");
		writeFileSync(file, "a\nb\n");

		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		vi.spyOn(store, "snapshot").mockImplementation(() => {
			throw new Error("disk full");
		});
		const tool = createEditTool(workspace, { backupStore: store });

		await expect(tool.execute("id", { path: "f.txt", edits: [{ oldText: "b", newText: "B" }] })).rejects.toThrow(
			"Could not back up f.txt before editing",
		);
		expect(readFileSync(file, "utf8")).toBe("a\nb\n");
	});
});

describe("AgentSession workspace backup wiring", () => {
	test("writes through the built-in tool back up under the session agent dir", async () => {
		const harness = await createHarness({
			responses: [{ toolCalls: [{ name: "write", args: { path: "f.txt", content: "one" } }] }, "done"],
			settings: { approvalMode: "yolo" },
		});
		try {
			const target = join(harness.tempDir, "f.txt");
			writeFileSync(target, "old");

			await harness.session.prompt("write it");

			const sessionId = harness.sessionManager.getSessionId();
			expect(readFileSync(target, "utf8")).toBe("one");
			expect(journalLines(harness.tempDir, sessionId).map((line) => JSON.parse(line).kind)).toEqual([
				"begin",
				"complete",
			]);
			expect(readFileSync(join(blobDir(harness.tempDir, sessionId), `${hashOf("old")}.bak`), "utf8")).toBe("old");
			// The real agent dir is never used when the session has an explicit one.
			expect(existsSync(join(getAgentDir(), "workspace-backups", sessionId))).toBe(false);
		} finally {
			harness.cleanup();
		}
	});

	test("resets the per-turn snapshot dedup at turn_end", async () => {
		const harness = await createHarness({
			responses: [
				{
					toolCalls: [
						{ name: "write", args: { path: "f.txt", content: "first" } },
						{ name: "write", args: { path: "f.txt", content: "second" } },
					],
				},
				"done",
				{ toolCalls: [{ name: "write", args: { path: "f.txt", content: "third" } }] },
				"done",
			],
			settings: { approvalMode: "yolo" },
		});
		try {
			const target = join(harness.tempDir, "f.txt");
			writeFileSync(target, "original");
			const sessionId = harness.sessionManager.getSessionId();

			await harness.session.prompt("first turn");
			// Each completed write reopens the snapshot window: the second write backs up the first
			// write's output, then records its own completion.
			expect(readFileSync(target, "utf8")).toBe("second");
			const firstTurn = journalLines(harness.tempDir, sessionId).map((line) => JSON.parse(line).kind);
			expect(firstTurn.filter((kind) => kind === "begin")).toHaveLength(2);
			expect(firstTurn.filter((kind) => kind === "complete")).toHaveLength(2);
			expect(readFileSync(join(blobDir(harness.tempDir, sessionId), `${hashOf("first")}.bak`), "utf8")).toBe(
				"first",
			);

			await harness.session.prompt("second turn");
			// turn_end cleared the dedup map, so the next turn snapshots the file again.
			expect(readFileSync(target, "utf8")).toBe("third");
			const secondTurn = journalLines(harness.tempDir, sessionId).map((line) => JSON.parse(line).kind);
			expect(secondTurn.filter((kind) => kind === "begin")).toHaveLength(3);
			expect(secondTurn.filter((kind) => kind === "complete")).toHaveLength(3);
		} finally {
			harness.cleanup();
		}
	});

	test("forwards an oversized-backup warning from a real write", async () => {
		const warnings: string[] = [];
		const harness = await createHarness({
			onWarning: (message) => warnings.push(message),
			responses: [{ toolCalls: [{ name: "write", args: { path: "big.txt", content: "new" } }] }, "done"],
			settings: { approvalMode: "yolo" },
		});
		try {
			const target = join(harness.tempDir, "big.txt");
			writeFileSync(target, Buffer.alloc(DEFAULT_BACKUP_MAX_BYTES + 1, 0x61));
			await harness.session.prompt("write it");

			expect(readFileSync(target, "utf8")).toBe("new");
			expect(warnings.some((message) => message.includes("threshold"))).toBe(true);
		} finally {
			harness.cleanup();
		}
	});

	test("getWorkspaceRecoveryCandidates reports a backup whose target disappeared", async () => {
		const harness = await createHarness({
			responses: [{ toolCalls: [{ name: "write", args: { path: "f.txt", content: "one" } }] }, "done"],
			settings: { approvalMode: "yolo" },
		});
		try {
			const target = join(harness.tempDir, "f.txt");
			writeFileSync(target, "old");
			// The approval gate passes canonical (long-form) paths to tools. CI's temp directory
			// arrives as an 8.3 alias; compare against the canonical target, not the alias spelling.
			const canonicalTarget = realpathSync.native(target);
			await harness.session.prompt("write it");
			rmSync(target);

			const candidates = harness.session.getWorkspaceRecoveryCandidates();
			expect(candidates).toHaveLength(1);
			expect(candidates[0].targetPath).toBe(canonicalTarget);
			expect(candidates[0].reason).toBe("missing-target");
		} finally {
			harness.cleanup();
		}
	});
});
