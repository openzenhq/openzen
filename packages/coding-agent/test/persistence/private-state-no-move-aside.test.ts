import { createHash } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { AuthStorage, FileAuthStorageBackend } from "../../src/core/auth-storage.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { CURRENT_SETTINGS_VERSION } from "../../src/core/settings-schema.ts";
import { ProjectTrustStore } from "../../src/core/trust-manager.ts";
import { WorkspaceBackupStore } from "../../src/core/workspace-backup.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
	for (const dir of temporaryDirectories.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function createTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "openzen-private-no-move-aside-"));
	temporaryDirectories.push(dir);
	return dir;
}

function backupSiblings(dir: string): string[] {
	return readdirSync(dir).filter((name) => name.includes(".bak"));
}

// An open descriptor in this process blocks a Windows rename-over, forcing the persistent-EPERM
// branch after the 2 s retry. Private-state publishes must fail cleanly and keep the old target.
describe.skipIf(process.platform !== "win32")("private-state publish without move-aside", () => {
	test("settings keeps the old file and reports the error", async () => {
		const root = createTempDir();
		const agentDir = join(root, "agent");
		const projectDir = join(root, "project");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(projectDir, { recursive: true });
		const settingsPath = join(agentDir, "settings.json");
		// Start at the current format so the load-time migration does not rewrite the file before
		// the simulated publish failure; this test isolates the failed-save behavior.
		const original = JSON.stringify({ schemaVersion: CURRENT_SETTINGS_VERSION, theme: "dark" });
		writeFileSync(settingsPath, original);
		const manager = SettingsManager.create(projectDir, agentDir);
		const holder = openSync(settingsPath, "r");
		try {
			manager.setTheme("light");
			await manager.flush();
		} finally {
			closeSync(holder);
		}

		expect(readFileSync(settingsPath, "utf-8")).toBe(original);
		expect(backupSiblings(agentDir)).toEqual([]);
		expect(manager.drainErrors().some(({ error }) => /EPERM/.test(error.message))).toBe(true);
	}, 15_000);

	test("auth keeps the old credentials and rejects the modification", async () => {
		const dir = createTempDir();
		const authPath = join(dir, "auth.json");
		const original = `${JSON.stringify({ anthropic: { type: "api_key", key: "old" } }, null, 2)}\n`;
		writeFileSync(authPath, original);
		const storage = AuthStorage.fromStorage(new FileAuthStorageBackend(authPath));
		const holder = openSync(authPath, "r");
		try {
			await expect(storage.modify("openai", async () => ({ type: "api_key", key: "new" }))).rejects.toThrow(/EPERM/);
		} finally {
			closeSync(holder);
		}

		expect(readFileSync(authPath, "utf-8")).toBe(original);
		expect(backupSiblings(dir)).toEqual([]);
	}, 15_000);

	test("workspace backup keeps the old blob and rejects the snapshot", () => {
		const dir = createTempDir();
		const agentDir = join(dir, "agent");
		const target = join(dir, "source.txt");
		const content = Buffer.from("backup content");
		const hash = createHash("sha256").update(content).digest("hex");
		const blobDir = join(agentDir, "workspace-backups", "s1", "blobs");
		mkdirSync(blobDir, { recursive: true });
		const blobPath = join(blobDir, `${hash}.bak`);
		const original = "truncated";
		writeFileSync(blobPath, original);
		const store = new WorkspaceBackupStore({ agentDir, sessionId: "s1" });
		const holder = openSync(blobPath, "r");
		try {
			expect(() => store.snapshot(target, content)).toThrow(/EPERM/);
		} finally {
			closeSync(holder);
		}

		expect(readFileSync(blobPath, "utf8")).toBe(original);
		// The content-addressed blob itself ends in `.bak`; only a move-aside sibling may not appear.
		expect(readdirSync(blobDir).filter((name) => name !== `${hash}.bak` && name.includes(".bak"))).toEqual([]);
	}, 15_000);

	test("trust keeps the old file and rejects the decision", () => {
		const root = createTempDir();
		const agentDir = join(root, "agent");
		mkdirSync(agentDir, { recursive: true });
		const trustPath = join(agentDir, "trust.json");
		const original = "{}\n";
		writeFileSync(trustPath, original);
		const store = new ProjectTrustStore(agentDir);
		const holder = openSync(trustPath, "r");
		try {
			expect(() => store.set(join(root, "project"), true)).toThrow(/EPERM/);
		} finally {
			closeSync(holder);
		}

		expect(readFileSync(trustPath, "utf-8")).toBe(original);
		expect(backupSiblings(agentDir)).toEqual([]);
	}, 15_000);
});
