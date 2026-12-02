import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { readFile as fsReadFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@openzenhq/pi-agent-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalPrompt } from "../../src/core/approval.ts";
import { ApprovalGate, wrapToolWithApproval } from "../../src/core/approval-wrapper.ts";
import { getAuditLogPath } from "../../src/core/audit.ts";
import type { ToolDefinition } from "../../src/core/extensions/types.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
import { createEditToolDefinition } from "../../src/core/tools/edit.ts";
import {
	createAllToolDefinitions,
	createReadToolDefinition,
	createWriteToolDefinition,
} from "../../src/core/tools/index.ts";
import { readFileNoFollow } from "../../src/core/tools/path-utils.ts";
import { wrapToolDefinition } from "../../src/core/tools/tool-definition-wrapper.ts";
import { WorkspaceBackupStore, writeFileInPlace } from "../../src/core/workspace-backup.ts";
import { detectSupportedImageMimeTypeFromFileNoFollow } from "../../src/utils/mime.ts";

const directoryLinkType = process.platform === "win32" ? "junction" : "dir";
const posixFileSymlinks = process.platform !== "win32";

function linkDirectory(target: string, link: string): void {
	symlinkSync(target, link, directoryLinkType);
}

function resultText(result: { content: { type: string; text?: string }[] }): string {
	return result.content
		.filter(
			(block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string",
		)
		.map((block) => block.text)
		.join("\n");
}

describe("approval path identity", () => {
	let root: string;
	let workspace: string;
	let agentDir: string;
	let outside: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "openzen-path-identity-"));
		workspace = join(root, "workspace");
		agentDir = join(root, "agent");
		outside = join(root, "outside");
		mkdirSync(workspace, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(outside, { recursive: true });
		writeFileSync(join(outside, "secret.txt"), "TOPSECRET");
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	function gate(settings?: SettingsManager, approvalPrompt?: ApprovalPrompt): ApprovalGate {
		return new ApprovalGate({
			cwd: workspace,
			sessionId: "path-identity",
			agentDir,
			settingsManager: settings ?? SettingsManager.inMemory(),
			getApprovalPrompt: () => approvalPrompt,
		});
	}

	async function runTool(
		gateInstance: ApprovalGate,
		name: "read" | "write" | "edit" | "grep" | "ls",
		args: Record<string, unknown>,
	): Promise<{ result: Awaited<ReturnType<AgentTool["execute"]>>; argsSeen: Record<string, unknown> }> {
		let argsSeen: Record<string, unknown> = {};
		const definition = createAllToolDefinitions(workspace)[name];
		const wrapped = wrapToolDefinition(definition);
		const tool: AgentTool = {
			...wrapped,
			execute: async (id, params, signal, onUpdate) => {
				argsSeen = params as Record<string, unknown>;
				return wrapped.execute(id, params, signal, onUpdate);
			},
		};
		const result = await wrapToolWithApproval(
			tool,
			{ definition, sourceInfo: createSyntheticSourceInfo(`builtin:${name}`, { source: "builtin" }) },
			gateInstance,
		).execute("call", args);
		return { result, argsSeen };
	}

	function linkFinalToOutside(target: string): void {
		rmSync(target, { force: true });
		if (process.platform === "win32") symlinkSync(outside, target, "junction");
		else symlinkSync(join(outside, "secret.txt"), target);
	}

	async function executeDefinition(
		gateInstance: ApprovalGate,
		definition: ToolDefinition<any, any, any>,
		args: Record<string, unknown>,
	): Promise<Awaited<ReturnType<AgentTool["execute"]>>> {
		return wrapToolWithApproval(
			wrapToolDefinition<any>(definition),
			{
				definition,
				sourceInfo: createSyntheticSourceInfo(`builtin:${definition.name}`, { source: "builtin" }),
			},
			gateInstance,
		).execute("call", args);
	}

	it("fails closed on a dangling symlink and never creates its outside target", async () => {
		const danglingTarget = join(outside, "created-by-write-dir");
		linkDirectory(danglingTarget, join(workspace, "dangling"));

		const settings = SettingsManager.inMemory({ approvalMode: "yolo" });
		const { result, argsSeen } = await runTool(gate(settings), "write", {
			path: "dangling/file.txt",
			content: "PWNED",
		});
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("[permission_denied]");
		expect(argsSeen).toEqual({});
		expect(existsSync(danglingTarget)).toBe(false);

		const readRun = await runTool(gate(settings), "read", { path: "dangling/secret.txt" });
		expect(readRun.result.isError).toBe(true);
		expect(readRun.argsSeen).toEqual({});
		expect(resultText(readRun.result)).not.toContain("TOPSECRET");

		const audit = readFileSync(getAuditLogPath(agentDir, "path-identity"), "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as { phase: string; source?: string; decision?: string });
		expect(audit.filter((record) => record.phase === "requested")).toHaveLength(2);
		expect(audit.filter((record) => record.phase === "resolved" && record.decision === "deny")).toHaveLength(2);
	});

	it("fails closed on a dangling symlink that points inside the workspace", async () => {
		const insideTarget = join(workspace, "inside-target-dir");
		linkDirectory(insideTarget, join(workspace, "inside-dangling"));
		const { result } = await runTool(gate(SettingsManager.inMemory({ approvalMode: "yolo" })), "write", {
			path: "inside-dangling/file.txt",
			content: "x",
		});
		expect(result.isError).toBe(true);
		expect(existsSync(insideTarget)).toBe(false);
	});

	it("resolves read NFD variants through the gate's boundary", async (ctx) => {
		const nfcName = "café";
		const nfdName = nfcName.normalize("NFD");
		if (nfcName === nfdName) {
			ctx.skip("filesystem/filename already normalized; NFD variant is indistinguishable");
			return;
		}
		linkDirectory(outside, join(workspace, nfdName));

		const { result } = await runTool(gate(), "read", { path: `${nfcName}/secret.txt` });
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("[permission_denied]");
		expect(resultText(result)).not.toContain("TOPSECRET");
	});

	it("hands the canonical path to the tool while keeping the prompt target original", async () => {
		mkdirSync(join(workspace, "real"), { recursive: true });
		linkDirectory(join(workspace, "real"), join(workspace, "link"));
		const requests: string[] = [];
		const approvalPrompt: ApprovalPrompt = {
			isAvailable: () => true,
			request: async (request) => {
				requests.push(request.details);
				return "once";
			},
		};
		const { result, argsSeen } = await runTool(gate(undefined, approvalPrompt), "write", {
			path: "link/new.txt",
			content: "hello",
		});
		expect(result.isError).toBeUndefined();
		expect(requests).toEqual(["link/new.txt"]);
		expect(argsSeen.path).toBe(join(realpathSync.native(workspace), "real", "new.txt"));
		expect(readFileSync(join(workspace, "real", "new.txt"), "utf8")).toBe("hello");
	});

	it("hands the canonical search root to grep and ls", async () => {
		mkdirSync(join(workspace, "real"), { recursive: true });
		writeFileSync(join(workspace, "real", "visible.txt"), "TOKEN=visible");
		linkDirectory(join(workspace, "real"), join(workspace, "search-link"));
		const canonicalRoot = join(realpathSync.native(workspace), "real");

		const grepRun = await runTool(gate(), "grep", { pattern: "TOKEN", path: "search-link" });
		expect(grepRun.result.isError).toBeUndefined();
		expect(grepRun.argsSeen.path).toBe(canonicalRoot);
		expect(resultText(grepRun.result)).toContain("visible.txt");

		const lsRun = await runTool(gate(), "ls", { path: "search-link" });
		expect(lsRun.result.isError).toBeUndefined();
		expect(lsRun.argsSeen.path).toBe(canonicalRoot);
		expect(resultText(lsRun.result)).toContain("visible.txt");
	});

	it("rejects a final symlink swapped after the write tool's preflight check", async () => {
		const target = join(workspace, "final-write.txt");
		writeFileSync(target, "old");
		const definition = createWriteToolDefinition(workspace, {
			operations: {
				mkdir: async () => {},
				writeFile: async (path, content) => {
					linkFinalToOutside(path);
					await writeFileInPlace(path, content, {}, { noFollow: true });
				},
			},
		});
		const result = await executeDefinition(gate(SettingsManager.inMemory({ approvalMode: "yolo" })), definition, {
			path: "final-write.txt",
			content: "PWNED",
		});
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("[permission_denied]");
		expect(resultText(result)).toContain("Policy: builtin:write");
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("TOPSECRET");
	});

	it("rejects a final symlink swapped after the edit tool's preflight check", async () => {
		const target = join(workspace, "final-edit.txt");
		writeFileSync(target, "hello");
		const definition = createEditToolDefinition(workspace, {
			operations: {
				access: async () => {},
				readFile: (path) => fsReadFile(path),
				writeFile: async (path, content) => {
					linkFinalToOutside(path);
					await writeFileInPlace(path, content, {}, { noFollow: true });
				},
			},
		});
		const result = await executeDefinition(gate(SettingsManager.inMemory({ approvalMode: "yolo" })), definition, {
			path: "final-edit.txt",
			edits: [{ oldText: "hello", newText: "bye" }],
		});
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("[permission_denied]");
		expect(resultText(result)).toContain("Policy: builtin:edit");
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("TOPSECRET");
	});

	it("rejects a final symlink swapped after the read tool's preflight check", async () => {
		const target = join(workspace, "final-read.txt");
		writeFileSync(target, "hello");
		const definition = createReadToolDefinition(workspace, {
			operations: {
				access: async () => {},
				readFile: async (path) => {
					linkFinalToOutside(path);
					return readFileNoFollow(path, "read");
				},
				createReadStream: undefined,
				detectImageMimeType: undefined,
			},
		});
		const result = await executeDefinition(gate(SettingsManager.inMemory({ approvalMode: "yolo" })), definition, {
			path: "final-read.txt",
		});
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("[permission_denied]");
		expect(resultText(result)).toContain("Policy: builtin:read");
	});

	it("rejects a final symlink swapped before the edit read", async () => {
		const target = join(workspace, "final-edit-read.txt");
		writeFileSync(target, "hello");
		const definition = createEditToolDefinition(workspace, {
			operations: {
				access: async (path) => {
					linkFinalToOutside(path);
				},
				readFile: (path) => readFileNoFollow(path, "edit"),
				writeFile: async () => {},
			},
		});
		const result = await executeDefinition(gate(SettingsManager.inMemory({ approvalMode: "yolo" })), definition, {
			path: "final-edit-read.txt",
			edits: [{ oldText: "hello", newText: "bye" }],
		});
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("[permission_denied]");
		expect(resultText(result)).toContain("Policy: builtin:edit");
		expect(JSON.stringify(result.details)).not.toContain("TOPSECRET");
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("TOPSECRET");
	});

	it("does not snapshot a symlink target during write backup", () => {
		const target = join(workspace, "backup-target.txt");
		writeFileSync(target, "old");
		const store = new WorkspaceBackupStore({ agentDir, sessionId: "backup-nofollow" });
		linkFinalToOutside(target);
		let code: string | undefined;
		try {
			store.snapshotFromDisk(target);
		} catch (error) {
			code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;
		}
		expect(code).toBe("ELOOP");
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("TOPSECRET");
	});

	it("rejects a final symlink swapped during image sniffing", async () => {
		const target = join(workspace, "final-image.png");
		writeFileSync(
			target,
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]),
		);
		const definition = createReadToolDefinition(workspace, {
			operations: {
				access: async () => {},
				readFile: (path) => readFileNoFollow(path, "read"),
				detectImageMimeType: async (path) => {
					linkFinalToOutside(path);
					return detectSupportedImageMimeTypeFromFileNoFollow(path);
				},
			},
		});
		const result = await executeDefinition(gate(SettingsManager.inMemory({ approvalMode: "yolo" })), definition, {
			path: "final-image.png",
		});
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("[permission_denied]");
		expect(resultText(result)).toContain("Policy: builtin:read");
	});

	it("rejects a final-component symlink swapped in after authorization and before open", async (ctx) => {
		if (!posixFileSymlinks) {
			ctx.skip("final-component file symlink creation needs a Windows privilege this host does not grant");
			return;
		}
		const target = join(workspace, "swap-target.txt");
		class SwapGate extends ApprovalGate {
			override async authorizeCall(
				entry: Parameters<ApprovalGate["authorizeCall"]>[0],
				toolCallId: string,
				args: unknown,
				signal: AbortSignal | undefined,
			): ReturnType<ApprovalGate["authorizeCall"]> {
				const result = await super.authorizeCall(entry, toolCallId, args, signal);
				if (result.kind === "allowed") {
					symlinkSync(join(outside, "secret.txt"), target);
				}
				return result;
			}
		}
		const swapGate = new SwapGate({
			cwd: workspace,
			sessionId: "swap-gate",
			agentDir,
			settingsManager: SettingsManager.inMemory({ approvalMode: "yolo" }),
			getApprovalPrompt: () => undefined,
		});
		const { result } = await runTool(swapGate, "write", { path: "swap-target.txt", content: "PWNED" });
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("[permission_denied]");
		expect(resultText(result)).toContain("Policy: builtin:write");
		expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("TOPSECRET");
	});
});
