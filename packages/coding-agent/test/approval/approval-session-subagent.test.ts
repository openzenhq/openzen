import { createHash } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	type ApprovalMode,
	type ApprovalPrompt,
	deriveApprovalTargets,
	type FeatureTrust,
} from "../../src/core/approval.ts";
import { ApprovalGate } from "../../src/core/approval-wrapper.ts";
import type { ApprovalTarget } from "../../src/core/extensions/types.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { builtinEntry, inlineEntry, makeDirs, makeTool, resultText, ScriptedPrompt } from "./approval-test-helpers.ts";

const trust: FeatureTrust = { hasFeatureId: (id) => id === "task" };

function digest(task: string): string {
	return `sha256:${createHash("sha256").update(task, "utf8").digest("hex")}`;
}

function sessionReadTool(customType: string) {
	return makeTool({
		name: "session_reader",
		approval: "read",
		target: "session",
		approvalCacheTargets: () => [{ kind: "session", operation: "read", customType }],
	});
}

function sessionNameTool() {
	return makeTool({
		name: "session_namer",
		approval: "write",
		target: "session",
		approvalCacheTargets: () => [{ kind: "session", operation: "name" }],
	});
}

function sessionLabelTool() {
	return makeTool({
		name: "session_labeler",
		approval: "write",
		target: "session",
		approvalCacheTargets: (args) => [
			{ kind: "session", operation: "label", entryId: (args as { id?: string }).id ?? "" },
		],
	});
}

function uiTool() {
	return makeTool({
		name: "ask_user",
		approval: "read",
		target: "ui",
		approvalCacheTargets: () => [{ kind: "ui", operation: "prompt" }],
	});
}

function subagentTool(scope: "task" | "agent") {
	return makeTool({
		name: "task",
		approval: "exec",
		target: "subagent",
		approvalCacheTargets: (args) => {
			const { agent, task } = args as { agent?: string; task?: string };
			if (agent === undefined || task === undefined) return undefined;
			return [{ kind: "subagent", agent, taskDigest: digest(task), scope }];
		},
		formatApprovalDetails: (args) => (args as { agent?: string }).agent ?? "task",
	});
}

function createGate(options: {
	cwd: string;
	agentDir: string;
	mode?: ApprovalMode;
	prompt?: ApprovalPrompt;
	featureTrust?: FeatureTrust | null;
	settings?: SettingsManager;
}) {
	const settingsManager = options.settings ?? SettingsManager.inMemory({ approvalMode: options.mode ?? "always-ask" });
	return new ApprovalGate({
		cwd: options.cwd,
		sessionId: "metadata-session",
		agentDir: options.agentDir,
		settingsManager,
		getApprovalPrompt: () => options.prompt,
		...(options.featureTrust === null ? {} : { featureTrust: options.featureTrust ?? trust }),
	});
}

describe("session and subagent approval targets", () => {
	let root: string;
	let cwd: string;
	let agentDir: string;

	beforeEach(() => {
		({ root, cwd, agentDir } = makeDirs("openzen-session-target-"));
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("auto-allows a read of the feature's own customType", async () => {
		const prompt = new ScriptedPrompt("deny");
		const gate = createGate({ cwd, agentDir, prompt });
		const result = await gate.authorize(builtinEntry(sessionReadTool("task.run"), "task"), "own", {}, undefined);
		expect(result).toBeUndefined();
		expect(prompt.requests).toHaveLength(0);
	});

	it("denies another feature's customType, core entries, and untyped reads", async () => {
		const prompt = new ScriptedPrompt("deny");
		const gate = createGate({ cwd, agentDir, prompt });
		for (const [index, customType] of ["other.run", "core.job", "user"].entries()) {
			const denied = await gate.authorize(
				builtinEntry(sessionReadTool(customType), "task"),
				`other-${index}`,
				{},
				undefined,
			);
			expect(denied?.isError).toBe(true);
			expect(resultText(denied!)).toContain("Decision source: safety");
		}
		expect(prompt.requests).toHaveLength(0);
	});

	it("denies session reads without a builtin feature source", async () => {
		const prompt = new ScriptedPrompt("deny");
		const gate = createGate({ cwd, agentDir, prompt });
		const denied = await gate.authorize(inlineEntry(sessionReadTool("task.run"), "task"), "inline", {}, undefined);
		expect(denied?.isError).toBe(true);
		expect(resultText(denied!)).toContain("Decision source: safety");
	});

	it("denies session reads from builtin infrastructure that the trust set excludes", async () => {
		const prompt = new ScriptedPrompt("deny");
		const gate = createGate({ cwd, agentDir, prompt });
		for (const [index, [source, customType]] of [
			["codemode", "codemode.secret"],
			["tool-search", "tool-search.state"],
			["llama.cpp", "llama.cpp.state"],
		].entries()) {
			const denied = await gate.authorize(
				builtinEntry(sessionReadTool(customType), source),
				`infrastructure-${index}`,
				{},
				undefined,
			);
			expect(denied?.isError, source).toBe(true);
			expect(resultText(denied!), source).toContain("Decision source: safety");
		}
		expect(prompt.requests).toHaveLength(0);
	});

	it("denies session reads when the injected trust excludes the feature id", async () => {
		const prompt = new ScriptedPrompt("deny");
		const gate = createGate({ cwd, agentDir, prompt, featureTrust: { hasFeatureId: () => false } });
		const denied = await gate.authorize(
			builtinEntry(sessionReadTool("task.run"), "task"),
			"untrusted-feature",
			{},
			undefined,
		);
		expect(denied?.isError).toBe(true);
		expect(resultText(denied!)).toContain("Decision source: safety");
		expect(prompt.requests).toHaveLength(0);
	});

	it("keeps own session reads and UI prompts usable after an approval setup failure", async () => {
		writeFileSync(join(agentDir, "settings.json"), "{ not json");
		const settingsManager = SettingsManager.create(cwd, agentDir);
		expect(settingsManager.hasSettingsLoadFailure()).toBe(true);
		const gate = createGate({ cwd, agentDir, settings: settingsManager });
		expect(await gate.authorize(builtinEntry(uiTool(), "task"), "ui-setup", {}, undefined)).toBeUndefined();
		expect(
			await gate.authorize(builtinEntry(sessionReadTool("task.run"), "task"), "session-setup", {}, undefined),
		).toBeUndefined();
	});

	it("treats session name writes as a normal write-tier prompt", async () => {
		const prompt = new ScriptedPrompt("deny");
		const promptGate = createGate({ cwd, agentDir, prompt });
		const denied = await promptGate.authorize(builtinEntry(sessionNameTool(), "task"), "name-1", {}, undefined);
		expect(denied?.isError).toBe(true);
		expect(prompt.requests).toHaveLength(1);
		expect(prompt.requests[0]?.tier).toBe("write");

		const writePrompt = new ScriptedPrompt("deny");
		const writeGate = createGate({ cwd, agentDir, mode: "write", prompt: writePrompt });
		expect(
			await writeGate.authorize(builtinEntry(sessionNameTool(), "task"), "name-2", {}, undefined),
		).toBeUndefined();
		expect(writePrompt.requests).toHaveLength(0);
	});

	it("pins a label grant to the exact entry id", async () => {
		const prompt = new ScriptedPrompt("session");
		const gate = createGate({ cwd, agentDir, prompt });
		const entry = builtinEntry(sessionLabelTool(), "task");

		expect(await gate.authorize(entry, "label-1", { id: "entry-a" }, undefined)).toBeUndefined();
		expect(await gate.authorize(entry, "label-2", { id: "entry-a" }, undefined)).toBeUndefined();
		expect(prompt.requests).toHaveLength(1);
		expect(await gate.authorize(entry, "label-3", { id: "entry-b" }, undefined)).toBeUndefined();
		expect(prompt.requests).toHaveLength(2);
	});

	it("denies an empty label entry id", async () => {
		const prompt = new ScriptedPrompt("deny");
		const gate = createGate({ cwd, agentDir, prompt });
		const denied = await gate.authorize(builtinEntry(sessionLabelTool(), "task"), "empty", { id: "" }, undefined);
		expect(denied?.isError).toBe(true);
		expect(resultText(denied!)).toContain("Decision source: safety");
	});

	it("auto-allows UI prompts without asking for permission to ask", async () => {
		const prompt = new ScriptedPrompt("deny");
		const gate = createGate({ cwd, agentDir, prompt });
		expect(await gate.authorize(builtinEntry(uiTool(), "task"), "ui", {}, undefined)).toBeUndefined();
		expect(prompt.requests).toHaveLength(0);
	});

	it("derives a subagent target with a sha256 task digest", () => {
		const derived = deriveApprovalTargets(subagentTool("task"), "exec", { agent: "researcher", task: "hello" });
		expect(derived.derivable).toBe(true);
		expect(derived.targets).toEqual([
			{
				kind: "subagent",
				agent: "researcher",
				taskDigest: "sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
				scope: "task",
			},
		]);
	});

	it("denies an invalid subagent digest with a safety source", async () => {
		const prompt = new ScriptedPrompt("deny");
		const gate = createGate({ cwd, agentDir, prompt });
		const definition = makeTool({
			name: "task",
			approval: "exec",
			target: "subagent",
			approvalCacheTargets: () => [
				{ kind: "subagent", agent: "researcher", taskDigest: "sha256:not-a-digest", scope: "task" },
			],
		});
		const denied = await gate.authorize(builtinEntry(definition, "task"), "bad", {}, undefined);
		expect(denied?.isError).toBe(true);
		expect(resultText(denied!)).toContain("Decision source: safety");
	});

	it("lets an agent-scoped subagent grant cover any task for the agent", async () => {
		const prompt = new ScriptedPrompt("session");
		const gate = createGate({ cwd, agentDir, mode: "write", prompt });
		const entry = builtinEntry(subagentTool("agent"), "task");

		expect(await gate.authorize(entry, "one", { agent: "researcher", task: "first" }, undefined)).toBeUndefined();
		expect(await gate.authorize(entry, "two", { agent: "researcher", task: "second" }, undefined)).toBeUndefined();
		expect(prompt.requests).toHaveLength(1);
		expect(prompt.requests[0]?.tier).toBe("exec");
	});

	it("does not let a task-scoped subagent grant cover another task", async () => {
		const prompt = new ScriptedPrompt("session");
		const gate = createGate({ cwd, agentDir, mode: "write", prompt });
		const entry = builtinEntry(subagentTool("task"), "task");

		await gate.authorize(entry, "one", { agent: "researcher", task: "first" }, undefined);
		await gate.authorize(entry, "two", { agent: "researcher", task: "second" }, undefined);
		expect(prompt.requests).toHaveLength(2);
	});

	it("does not let a task-scoped grant cover an agent-scoped target", async () => {
		const prompt = new ScriptedPrompt("session");
		const gate = createGate({ cwd, agentDir, mode: "write", prompt });
		await gate.authorize(
			builtinEntry(subagentTool("task"), "task"),
			"one",
			{ agent: "researcher", task: "first" },
			undefined,
		);
		expect(
			await gate.authorize(
				builtinEntry(subagentTool("agent"), "task"),
				"two",
				{ agent: "researcher", task: "first" },
				undefined,
			),
		).toBeUndefined();
		expect(prompt.requests).toHaveLength(2);
	});

	it("re-derives and rejects a session label target changed during the prompt", async () => {
		let entryId = "entry-a";
		const prompt = new ScriptedPrompt(() => {
			entryId = "entry-b";
			return "once";
		});
		const gate = createGate({ cwd, agentDir, prompt });
		const definition = makeTool({
			name: "session_labeler",
			approval: "write",
			target: "session",
			approvalCacheTargets: () => [{ kind: "session", operation: "label", entryId }],
		});
		const result = await gate.authorize(builtinEntry(definition, "task"), "changed-label", {}, undefined);
		expect(result?.isError).toBe(true);
		expect(resultText(result!)).toContain("approved target changed");
		expect(resultText(result!)).toContain("Decision source: safety");
	});

	it("re-derives and rejects a subagent target changed during the prompt", async () => {
		let task = "first";
		const prompt = new ScriptedPrompt(() => {
			task = "second";
			return "once";
		});
		const gate = createGate({ cwd, agentDir, mode: "write", prompt });
		const definition = makeTool({
			name: "task",
			approval: "exec",
			target: "subagent",
			approvalCacheTargets: (args) => {
				const agent = (args as { agent?: string }).agent ?? "researcher";
				return [{ kind: "subagent", agent, taskDigest: digest(task), scope: "task" }];
			},
		});
		const result = await gate.authorize(builtinEntry(definition, "task"), "changed-task", {}, undefined);
		expect(result?.isError).toBe(true);
		expect(resultText(result!)).toContain("approved target changed");
		expect(resultText(result!)).toContain("Decision source: safety");
	});

	it("accepts only structured session and subagent targets from hooks", () => {
		const definition = makeTool({
			name: "invalid",
			approval: "read",
			target: "session",
			approvalCacheTargets: () => [{ kind: "session", operation: "read" } as ApprovalTarget],
		});
		expect(deriveApprovalTargets(definition, "read", {}).derivable).toBe(false);
	});
});
