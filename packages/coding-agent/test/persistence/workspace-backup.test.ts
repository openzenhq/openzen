import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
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
	formatWorkspaceRecoveryNotice,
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

	test("listRecoveryCandidates flags a backup newer than its target", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		const target = join(workspace, "f.txt");
		writeFileSync(target, "current");

		store.snapshot(target, Buffer.from("backup"));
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

		expect(store.listRecoveryCandidates()).toHaveLength(0);
	});

	test("listRecoveryCandidates keeps the latest backup per target", () => {
		const workspace = createTempDir();
		const agent = createTempDir();
		const store = new WorkspaceBackupStore({ agentDir: agent, sessionId: "s1" });
		const target = join(workspace, "f.txt");
		writeFileSync(target, "current");

		store.snapshot(target, Buffer.from("v1"));
		store.resetTurn();
		store.snapshot(target, Buffer.from("v2-latest"));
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
		]);

		expect(notice).toContain("were not restored automatically");
		expect(notice).toContain("- /work/f.txt (missing-target): backup at /agent/blobs/abc.bak");
		expect(notice).toContain("- /work/g.txt (newer-backup): backup at /agent/blobs/def.bak");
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

	test.skipIf(process.platform === "win32")("preserves the inode across an overwrite", async () => {
		const dir = createTempDir();
		const file = join(dir, "f.txt");
		writeFileSync(file, "original");
		const before = statSync(file).ino;

		await writeFileInPlace(file, "replacement");

		expect(statSync(file).ino).toBe(before);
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
		expect(journalLines(agent)).toHaveLength(1);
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
		});
		try {
			const target = join(harness.tempDir, "f.txt");
			writeFileSync(target, "old");

			await harness.session.prompt("write it");

			const sessionId = harness.sessionManager.getSessionId();
			expect(readFileSync(target, "utf8")).toBe("one");
			expect(journalLines(harness.tempDir, sessionId)).toHaveLength(1);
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
		});
		try {
			const target = join(harness.tempDir, "f.txt");
			writeFileSync(target, "original");
			const sessionId = harness.sessionManager.getSessionId();

			await harness.session.prompt("first turn");
			// Two writes to one file in a single turn share the one pre-turn snapshot.
			expect(readFileSync(target, "utf8")).toBe("second");
			expect(journalLines(harness.tempDir, sessionId)).toHaveLength(1);

			await harness.session.prompt("second turn");
			// turn_end cleared the dedup map, so the next turn snapshots the file again.
			expect(readFileSync(target, "utf8")).toBe("third");
			expect(journalLines(harness.tempDir, sessionId)).toHaveLength(2);
		} finally {
			harness.cleanup();
		}
	});

	test("getWorkspaceRecoveryCandidates reports a backup whose target disappeared", async () => {
		const harness = await createHarness({
			responses: [{ toolCalls: [{ name: "write", args: { path: "f.txt", content: "one" } }] }, "done"],
		});
		try {
			const target = join(harness.tempDir, "f.txt");
			writeFileSync(target, "old");
			await harness.session.prompt("write it");
			rmSync(target);

			const candidates = harness.session.getWorkspaceRecoveryCandidates();
			expect(candidates).toHaveLength(1);
			expect(candidates[0].targetPath).toBe(target);
			expect(candidates[0].reason).toBe("missing-target");
		} finally {
			harness.cleanup();
		}
	});
});
