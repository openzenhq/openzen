import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@openzenhq/pi-agent-core";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalGate, createSetupDenialTool } from "../../src/core/approval-wrapper.ts";
import type { ApprovalAuditEntry, AuditRecordInput } from "../../src/core/audit.ts";
import { AuditLog, digestApprovalTargets, getAuditLogPath } from "../../src/core/audit.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
import { createAllToolDefinitions } from "../../src/core/tools/index.ts";

function entries(path: string): ApprovalAuditEntry[] {
	return readFileSync(path, "utf8")
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as ApprovalAuditEntry);
}

describe("approval audit", () => {
	let root: string;
	let cwd: string;
	let agentDir: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "openzen-audit-"));
		cwd = join(root, "workspace");
		agentDir = join(root, "agent");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(join(cwd, "inside.txt"), "inside");
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	function gate(
		sessionId: string,
		options: { settings?: SettingsManager; onWarning?: (message: string) => void } = {},
	) {
		const definitions = createAllToolDefinitions(cwd);
		const settingsManager = options.settings ?? SettingsManager.inMemory();
		return {
			definitions,
			gate: new ApprovalGate({
				cwd,
				sessionId,
				agentDir,
				settingsManager,
				getApprovalPrompt: () => undefined,
				onWarning: options.onWarning,
			}),
		};
	}

	it("writes paired requested/resolved records with digests and no arguments", async () => {
		const { definitions, gate: approval } = gate("audit-session");
		const readEntry = {
			definition: definitions.read,
			sourceInfo: createSyntheticSourceInfo("builtin:read", { source: "builtin" }),
		};
		const writeEntry = {
			definition: definitions.write,
			sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
		};
		expect(await approval.authorize(readEntry, "read-call", { path: "inside.txt" }, undefined)).toBeUndefined();
		const denied = await approval.authorize(
			writeEntry,
			"write-call",
			{ path: "inside.txt", content: "TOP SECRET CONTENT" },
			undefined,
		);
		expect(denied?.isError).toBe(true);

		const records = entries(getAuditLogPath(agentDir, "audit-session"));
		expect(records).toHaveLength(4);
		expect(records.map((record) => record.phase)).toEqual(["requested", "resolved", "requested", "resolved"]);
		expect(records[1]).toMatchObject({
			toolName: "read",
			decision: "allow",
			source: "mode",
			mode: "always-ask",
			tier: "read",
		});
		expect(records[3]).toMatchObject({ toolName: "write", decision: "deny", source: "headless", tier: "write" });
		for (const record of records) {
			expect(record.sessionId).toBe("audit-session");
			expect(record.targetDigest).toMatch(/^sha256:/);
			expect(record.argsHash).toMatch(/^sha256:/);
		}
		const raw = JSON.stringify(records);
		expect(raw).not.toContain("TOP SECRET CONTENT");
		expect(raw).not.toContain("inside.txt");
	});

	it("keeps the audit file after the session file is deleted", async () => {
		const { definitions, gate: approval } = gate("deleted-session");
		await approval.authorize(
			{
				definition: definitions.read,
				sourceInfo: createSyntheticSourceInfo("builtin:read", { source: "builtin" }),
			},
			"read-call",
			{ path: "inside.txt" },
			undefined,
		);
		const auditPath = getAuditLogPath(agentDir, "deleted-session");
		expect(existsSync(auditPath)).toBe(true);

		const sessionFile = join(root, "deleted-session.jsonl");
		writeFileSync(sessionFile, "{}\n");
		unlinkSync(sessionFile);
		expect(existsSync(auditPath)).toBe(true);
		expect(entries(auditPath)).toHaveLength(2);
	});

	it("does not interleave records from two concurrent sessions", async () => {
		const first = gate("session-one").gate;
		const second = gate("session-two").gate;
		const definitions = createAllToolDefinitions(cwd);
		const readEntry = {
			definition: definitions.read,
			sourceInfo: createSyntheticSourceInfo("builtin:read", { source: "builtin" }),
		};
		await Promise.all([
			...Array.from({ length: 5 }, (_, index) =>
				first.authorize(readEntry, `one-${index}`, { path: "inside.txt" }, undefined),
			),
			...Array.from({ length: 5 }, (_, index) =>
				second.authorize(readEntry, `two-${index}`, { path: "inside.txt" }, undefined),
			),
		]);
		const one = entries(getAuditLogPath(agentDir, "session-one"));
		const two = entries(getAuditLogPath(agentDir, "session-two"));
		expect(one).toHaveLength(10);
		expect(two).toHaveLength(10);
		for (const record of [...one, ...two]) {
			expect(record.toolCallId).toMatch(/^(one|two)-[0-4]$/);
		}
	});

	it("fails closed when the audit sink cannot open", async () => {
		const warnings: string[] = [];
		const auditAsFile = join(root, "not-a-directory");
		writeFileSync(auditAsFile, "x");
		const definitions = createAllToolDefinitions(cwd);
		const approval = new ApprovalGate({
			cwd,
			sessionId: "no-audit",
			agentDir: auditAsFile,
			settingsManager: SettingsManager.inMemory(),
			getApprovalPrompt: () => undefined,
			onWarning: (message) => warnings.push(message),
		});
		const readEntry = {
			definition: definitions.read,
			sourceInfo: createSyntheticSourceInfo("builtin:read", { source: "builtin" }),
		};
		const writeEntry = {
			definition: definitions.write,
			sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
		};
		expect(await approval.authorize(readEntry, "read-call", { path: "inside.txt" }, undefined)).toBeUndefined();
		const denied = await approval.authorize(
			writeEntry,
			"write-call",
			{ path: "inside.txt", content: "x" },
			undefined,
		);
		expect(denied?.isError).toBe(true);
		expect(
			denied?.content.some((block) => block.type === "text" && block.text.includes("Decision source: setup")),
		).toBe(true);
		expect(warnings.some((message) => message.includes("Approval setup failed"))).toBe(true);
	});

	it("denies write, exec and outside reads when approval rules fail to load", async () => {
		writeFileSync(join(agentDir, "settings.json"), "{ not json");
		const settingsManager = SettingsManager.create(cwd, agentDir);
		expect(settingsManager.hasSettingsLoadFailure()).toBe(true);
		const warnings: string[] = [];
		const { definitions, gate: approval } = gate("broken-rules", {
			settings: settingsManager,
			onWarning: (message) => warnings.push(message),
		});
		const readEntry = {
			definition: definitions.read,
			sourceInfo: createSyntheticSourceInfo("builtin:read", { source: "builtin" }),
		};
		const writeEntry = {
			definition: definitions.write,
			sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
		};
		const bashEntry = {
			definition: definitions.bash,
			sourceInfo: createSyntheticSourceInfo("builtin:bash", { source: "builtin" }),
		};
		expect(await approval.authorize(readEntry, "read-1", { path: "inside.txt" }, undefined)).toBeUndefined();
		const outside = join(root, "outside.txt");
		writeFileSync(outside, "outside");
		const outsideRead = await approval.authorize(readEntry, "read-2", { path: outside }, undefined);
		expect(outsideRead?.isError).toBe(true);
		const write = await approval.authorize(writeEntry, "write-1", { path: "inside.txt", content: "x" }, undefined);
		expect(write?.isError).toBe(true);
		const exec = await approval.authorize(bashEntry, "bash-1", { command: "git status" }, undefined);
		expect(exec?.isError).toBe(true);
		expect(
			[outsideRead, write, exec].every((result) =>
				result?.content.some((block) => block.type === "text" && block.text.includes("Decision source: setup")),
			),
		).toBe(true);
		expect(warnings.some((message) => message.includes("Approval setup failed"))).toBe(true);
	});

	it("denies every call when the wrapper itself cannot be installed", async () => {
		let executed = 0;
		const warnings: string[] = [];
		const tool: AgentTool = {
			name: "broken",
			label: "broken",
			description: "",
			parameters: Type.Object({}),
			execute: async () => {
				executed++;
				return { content: [{ type: "text", text: "ran" }], details: {} };
			},
		};
		const denied = createSetupDenialTool(tool, "install failed", (message) => warnings.push(message));
		const result = await denied.execute("call", {});
		expect(result.isError).toBe(true);
		expect(
			result.content.some((block) => block.type === "text" && block.text.includes("Decision source: setup")),
		).toBe(true);
		expect(executed).toBe(0);
		expect(warnings[0]).toContain("install failed");
	});

	it("writes requested/resolved records for a boundary initialization failure", async () => {
		const definitions = createAllToolDefinitions(cwd);
		const approval = new ApprovalGate({
			cwd: join(root, "bad\u0000dir"),
			sessionId: "boundary-failure",
			agentDir,
			settingsManager: SettingsManager.inMemory(),
			getApprovalPrompt: () => undefined,
		});
		const entry = {
			definition: definitions.write,
			sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
		};
		const result = await approval.authorize(entry, "call", { path: "x.txt", content: "x" }, undefined);
		expect(result?.isError).toBe(true);
		const records = entries(getAuditLogPath(agentDir, "boundary-failure"));
		expect(records.map((record) => record.phase)).toEqual(["requested", "resolved"]);
		expect(records[1]).toMatchObject({ decision: "deny", source: "setup" });
	});

	it("writes requested/resolved records when target canonicalization fails", async () => {
		const definitions = createAllToolDefinitions(cwd);
		const { gate: approval } = gate("canonicalization-failure");
		const entry = {
			definition: definitions.write,
			sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
		};
		const result = await approval.authorize(entry, "call", { path: "\u0000bad", content: "x" }, undefined);
		expect(result?.isError).toBe(true);
		const records = entries(getAuditLogPath(agentDir, "canonicalization-failure"));
		expect(records.map((record) => record.phase)).toEqual(["requested", "resolved"]);
		expect(records[1]).toMatchObject({ decision: "deny", source: "safety" });
	});

	it("writes requested/resolved records when policy evaluation throws", async () => {
		const definitions = createAllToolDefinitions(cwd);
		const settingsManager = SettingsManager.inMemory();
		vi.spyOn(settingsManager, "getApprovalMode").mockImplementation(() => {
			throw new Error("policy unavailable");
		});
		const approval = new ApprovalGate({
			cwd,
			sessionId: "policy-failure",
			agentDir,
			settingsManager,
			getApprovalPrompt: () => undefined,
		});
		const entry = {
			definition: definitions.write,
			sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
		};
		const result = await approval.authorize(entry, "call", { path: "x.txt", content: "x" }, undefined);
		expect(result?.isError).toBe(true);
		const records = entries(getAuditLogPath(agentDir, "policy-failure"));
		expect(records.map((record) => record.phase)).toEqual(["requested", "resolved"]);
		expect(records[1]).toMatchObject({ decision: "deny", source: "setup" });
		vi.restoreAllMocks();
	});

	it("resolves an already-requested audit record without duplicating requested", async () => {
		const definitions = createAllToolDefinitions(cwd);
		const settingsManager = SettingsManager.inMemory();
		vi.spyOn(settingsManager, "getApprovalRules").mockImplementation(() => {
			throw new Error("rules unavailable");
		});
		const approval = new ApprovalGate({
			cwd,
			sessionId: "rules-failure",
			agentDir,
			settingsManager,
			getApprovalPrompt: () => undefined,
		});
		const entry = {
			definition: definitions.read,
			sourceInfo: createSyntheticSourceInfo("builtin:read", { source: "builtin" }),
		};
		const result = await approval.authorize(entry, "call", { path: "inside.txt" }, undefined);
		expect(result?.isError).toBe(true);
		const records = entries(getAuditLogPath(agentDir, "rules-failure"));
		expect(records.map((record) => record.phase)).toEqual(["requested", "resolved"]);
		expect(records[1]).toMatchObject({ decision: "deny", source: "setup" });
		vi.restoreAllMocks();
	});

	it("keeps the decision unchanged when an audit write fails", () => {
		const failures: string[] = [];
		const log = new AuditLog({
			agentDir,
			sessionId: "audit-write-failure",
			onFailure: (message) => failures.push(message),
		});
		log.close();
		const input: AuditRecordInput = {
			sessionId: "audit-write-failure",
			toolCallId: "call",
			toolName: "read",
			mode: "always-ask",
			tier: "read",
			policyKey: "builtin:read",
			targetDigest: "sha256:target",
			argsHash: "sha256:args",
		};
		expect(() => log.requested(input)).not.toThrow();
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("Could not write approval audit record");
	});

	it("digests every target kind without exposing its value", () => {
		const digest = "sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
		const targets = [
			{ kind: "path" as const, path: join(cwd, "secret.txt"), scope: "file" as const },
			{ kind: "command" as const, command: "git status" },
			{ kind: "network" as const, url: "https://secret.example/a", method: "GET", scope: "url" as const },
			{ kind: "session" as const, operation: "read" as const, customType: "task.run" },
			{ kind: "session" as const, operation: "label" as const, entryId: "entry-1" },
			{ kind: "ui" as const, operation: "prompt" as const },
			{ kind: "subagent" as const, agent: "researcher", taskDigest: digest, scope: "task" as const },
		] as const;
		const first = digestApprovalTargets(targets);
		expect(first).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(first).not.toContain("secret");
		expect(digestApprovalTargets([...targets].reverse())).toBe(first);
		expect(digestApprovalTargets([{ ...targets[2], method: "POST" }, ...targets.slice(3)])).not.toBe(first);
		expect(digestApprovalTargets([{ ...targets[6], scope: "agent" }, ...targets.slice(3, 6)])).not.toBe(first);
	});

	it("keeps a settings load failure fail-closed for the current gate after reload", async () => {
		writeFileSync(join(agentDir, "settings.json"), "{ not json");
		const settingsManager = SettingsManager.create(cwd, agentDir);
		expect(settingsManager.hasSettingsLoadFailure()).toBe(true);
		const definitions = createAllToolDefinitions(cwd);
		const entry = {
			definition: definitions.write,
			sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
		};
		const approval = new ApprovalGate({
			cwd,
			sessionId: "sticky-failure",
			agentDir,
			settingsManager,
			getApprovalPrompt: () => undefined,
		});
		const denied = await approval.authorize(entry, "call-1", { path: "x.txt", content: "x" }, undefined);
		expect(denied?.isError).toBe(true);

		writeFileSync(join(agentDir, "settings.json"), "{}\n");
		await settingsManager.reload();
		expect(settingsManager.hasSettingsLoadFailure()).toBe(false);
		const stillDenied = await approval.authorize(entry, "call-2", { path: "x.txt", content: "x" }, undefined);
		expect(stillDenied?.isError).toBe(true);
		expect(
			stillDenied?.content.some((block) => block.type === "text" && block.text.includes("Decision source: setup")),
		).toBe(true);

		// A new gate sees the recovered rules and falls back to the normal headless decision.
		const fresh = new ApprovalGate({
			cwd,
			sessionId: "sticky-failure-2",
			agentDir,
			settingsManager,
			getApprovalPrompt: () => undefined,
		});
		const freshDecision = await fresh.authorize(entry, "call-3", { path: "x.txt", content: "x" }, undefined);
		expect(
			freshDecision?.content.some(
				(block) => block.type === "text" && block.text.includes("Decision source: headless"),
			),
		).toBe(true);
	});
});
