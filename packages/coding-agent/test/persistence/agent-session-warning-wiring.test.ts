import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBuiltinModel } from "@openzenhq/pi-ai/providers/all";
import { afterEach, describe, expect, test, vi } from "vitest";

// Capture the options AgentSession hands to its workspace backup store without writing real backups.
const backupProbe = vi.hoisted(() => ({ constructed: [] as Array<Record<string, unknown>> }));

vi.mock("../../src/core/workspace-backup.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../src/core/workspace-backup.ts")>();
	class FakeWorkspaceBackupStore {
		constructor(options: Record<string, unknown>) {
			backupProbe.constructed.push(options);
		}
		snapshot(): void {}
		resetTurn(): void {}
		listRecoveryCandidates(): [] {
			return [];
		}
	}
	return {
		...actual,
		WorkspaceBackupStore: FakeWorkspaceBackupStore as unknown as typeof actual.WorkspaceBackupStore,
	};
});

import { DefaultResourceLoader } from "../../src/core/resource-loader.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";

let tempDir: string;

afterEach(() => {
	backupProbe.constructed.length = 0;
	if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

describe("AgentSession warning wiring", () => {
	test("hands the host warning callback to the workspace backup store", async () => {
		tempDir = mkdtempSync(join(tmpdir(), "openzen-session-warning-"));
		const cwd = tempDir;
		const agentDir = join(cwd, "agent");
		const settingsManager = SettingsManager.inMemory({});
		const resourceLoader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager,
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
		});
		await resourceLoader.reload();
		const sessionManager = SessionManager.inMemory(cwd);
		const warnings: string[] = [];
		const onWarning = (message: string): void => {
			warnings.push(message);
		};

		const { session } = await createAgentSession({
			cwd,
			agentDir,
			model: getBuiltinModel("anthropic", "claude-sonnet-4-5"),
			settingsManager,
			sessionManager,
			resourceLoader,
			onWarning,
		});

		expect(backupProbe.constructed).toHaveLength(1);
		expect(backupProbe.constructed[0]?.onWarning).toBe(onWarning);
		expect(backupProbe.constructed[0]?.sessionId).toBe(sessionManager.getSessionId());
		session.dispose();
	});
});
