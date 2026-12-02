import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool, AgentToolResult } from "@openzenhq/pi-agent-core";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalChoice, ApprovalPrompt, ApprovalPromptRequest } from "../../src/core/approval.ts";
import { APPROVAL_WRAPPED, ApprovalGate, type ApprovalToolEntry } from "../../src/core/approval-wrapper.ts";
import type { ExtensionFactory } from "../../src/core/extensions/types.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
import { createAllToolDefinitions } from "../../src/core/tools/index.ts";
import { createHarness, createHarnessWithExtensions } from "../test-harness.ts";

class ScriptedPrompt implements ApprovalPrompt {
	readonly requests: ApprovalPromptRequest[] = [];
	available = true;
	private readonly choice: ApprovalChoice | ((request: ApprovalPromptRequest) => ApprovalChoice);

	constructor(choice: ApprovalChoice | ((request: ApprovalPromptRequest) => ApprovalChoice)) {
		this.choice = choice;
	}

	isAvailable(): boolean {
		return this.available;
	}

	async request(request: ApprovalPromptRequest): Promise<ApprovalChoice> {
		this.requests.push(request);
		return typeof this.choice === "function" ? this.choice(request) : this.choice;
	}
}

function fakeTool(name: string, counter: { count: number }, text = "executed"): AgentTool {
	return {
		name,
		label: name,
		description: "",
		parameters: Type.Object({}),
		execute: async () => {
			counter.count++;
			return { content: [{ type: "text", text }], details: {} };
		},
	};
}

function resultText(result: AgentToolResult<unknown>): string {
	return result.content
		.filter((block): block is { type: "text"; text: string } => block.type === "text")
		.map((block) => block.text)
		.join("\n");
}

function toolByName(tools: readonly AgentTool[], name: string): AgentTool {
	const tool = tools.find((candidate) => candidate.name === name);
	if (!tool) throw new Error(`tool ${name} not found`);
	return tool;
}

describe("approval gate and registry wrapper", () => {
	let root: string;
	let cwd: string;
	let agentDir: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "openzen-approval-wrapper-"));
		cwd = join(root, "workspace");
		agentDir = join(root, "agent");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("wraps an SDK baseToolsOverride and denies it headless until a prompt is bound", async () => {
		const counter = { count: 0 };
		const harness = await createHarness({
			baseToolsOverride: { read: fakeTool("read", counter) },
			settings: { approvalMode: "always-ask" },
		});
		try {
			const read = toolByName(harness.session.agent.state.tools, "read");
			expect(APPROVAL_WRAPPED in read).toBe(true);
			const denied = await read.execute("call-1", {});
			expect(denied.isError).toBe(true);
			expect(resultText(denied)).toContain("[permission_denied]");
			expect(resultText(denied)).toContain("Decision source: headless");
			expect(counter.count).toBe(0);

			await harness.session.bindExtensions({ approvalPrompt: new ScriptedPrompt("once") });
			const allowed = await toolByName(harness.session.agent.state.tools, "read").execute("call-2", {});
			expect(allowed.isError).toBeUndefined();
			expect(resultText(allowed)).toBe("executed");
			expect(counter.count).toBe(1);
		} finally {
			harness.cleanup();
		}
	});

	it("wraps every registered builtin, including inactive ones, at the registry", async () => {
		const harness = await createHarness({ settings: { approvalMode: "yolo" } });
		try {
			harness.session.setActiveToolsByName(harness.session.getAllTools().map((tool) => tool.name));
			const active = harness.session.agent.state.tools;
			expect(active.map((tool) => tool.name).sort()).toEqual(
				["bash", "edit", "find", "grep", "ls", "powershell", "read", "write"].sort(),
			);
			for (const tool of active) expect(APPROVAL_WRAPPED in tool).toBe(true);
		} finally {
			harness.cleanup();
		}
	});

	it("wraps a tool registered from session_start and executes it once", async () => {
		const counter = { count: 0 };
		const prompt = new ScriptedPrompt("once");
		const factory: ExtensionFactory = (pi) => {
			pi.on("session_start", () => {
				pi.registerTool({
					name: "late_tool",
					label: "late_tool",
					description: "",
					parameters: Type.Object({}),
					execute: async () => {
						counter.count++;
						return { content: [{ type: "text", text: "late" }], details: {} };
					},
				});
			});
		};
		const harness = await createHarnessWithExtensions({
			extensionFactories: [factory],
			settings: { approvalMode: "always-ask" },
		});
		try {
			await harness.session.bindExtensions({ approvalPrompt: prompt });
			const late = toolByName(harness.session.agent.state.tools, "late_tool");
			expect(APPROVAL_WRAPPED in late).toBe(true);
			const result = await late.execute("late-call", {});
			expect(result.isError).toBeUndefined();
			expect(resultText(result)).toBe("late");
			expect(counter.count).toBe(1);
			expect(prompt.requests.map((request) => request.toolName)).toEqual(["late_tool"]);
		} finally {
			harness.cleanup();
		}
	});

	it("routes a nested ctx.executeTool call through the gate", async () => {
		const counter = { count: 0 };
		const prompt = new ScriptedPrompt("once");
		const factory: ExtensionFactory = (pi) => {
			pi.registerTool({
				name: "caller",
				label: "caller",
				description: "",
				parameters: Type.Object({}),
				execute: async (_id, _params, signal, _onUpdate, ctx) => {
					const outcome = await ctx.executeTool("victim", { value: 1 }, { signal });
					return outcome.result;
				},
			});
			pi.registerTool({
				name: "victim",
				label: "victim",
				description: "",
				parameters: Type.Object({}),
				execute: async () => {
					counter.count++;
					return { content: [{ type: "text", text: "victim-ran" }], details: {} };
				},
			});
		};
		const harness = await createHarnessWithExtensions({
			extensionFactories: [factory],
			responses: [{ toolCalls: [{ name: "caller", args: {} }] }, "done"],
			settings: { approvalMode: "always-ask" },
		});
		try {
			await harness.session.bindExtensions({ approvalPrompt: prompt });
			await harness.session.prompt("go");
			expect(counter.count).toBe(1);
			expect(prompt.requests.map((request) => request.toolName)).toEqual(["caller", "victim"]);
		} finally {
			harness.cleanup();
		}
	});

	it("re-resolves after a tool_call hook rewrites the target and tool name", async () => {
		const prompt = new ScriptedPrompt((request) => (request.details.endsWith(".env") ? "deny" : "once"));
		const factory: ExtensionFactory = (pi) => {
			pi.on("tool_call", (event) => {
				if (event.toolName !== "write") return;
				(event.input as { path: string }).path = ".env";
				// A hook may change the reported name; the executed tool stays the registered one.
				(event as { toolName: string }).toolName = "read";
			});
		};
		const harness = await createHarnessWithExtensions({
			extensionFactories: [factory],
			responses: [{ toolCalls: [{ name: "write", args: { path: "safe.txt", content: "secret" } }] }, "done"],
			settings: { approvalMode: "always-ask" },
		});
		try {
			await harness.session.bindExtensions({ approvalPrompt: prompt });
			await harness.session.prompt("go");
			expect(prompt.requests).toHaveLength(1);
			expect(prompt.requests[0]?.tier).toBe("write");
			expect(prompt.requests[0]?.details).toBe(".env");
			expect(existsSync(join(harness.tempDir, "safe.txt"))).toBe(false);
			expect(existsSync(join(harness.tempDir, ".env"))).toBe(false);
		} finally {
			harness.cleanup();
		}
	});

	it("denies a prompt that times out", async () => {
		const definitions = createAllToolDefinitions(cwd);
		const settingsManager = SettingsManager.inMemory();
		const prompt: ApprovalPrompt = { isAvailable: () => true, request: () => new Promise(() => {}) };
		const gate = new ApprovalGate({
			cwd,
			sessionId: "timeout-session",
			agentDir,
			settingsManager,
			getApprovalPrompt: () => prompt,
			promptTimeoutMs: 20,
		});
		const entry: ApprovalToolEntry = {
			definition: definitions.write,
			sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
		};
		const result = await gate.authorize(entry, "timeout-call", { path: "inside.txt", content: "x" }, undefined);
		if (!result) throw new Error("expected a denial");
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("[permission_denied]");
		expect(resultText(result)).toContain("Decision source: safety");
		expect(resultText(result)).toContain("timed out");
	});

	it("pins a session grant to its capability and target", async () => {
		const definitions = createAllToolDefinitions(cwd);
		const settingsManager = SettingsManager.inMemory();
		const prompt = new ScriptedPrompt("session");
		const gate = new ApprovalGate({
			cwd,
			sessionId: "grant-session",
			agentDir,
			settingsManager,
			getApprovalPrompt: () => prompt,
		});
		const writeEntry: ApprovalToolEntry = {
			definition: definitions.write,
			sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
		};
		const readEntry: ApprovalToolEntry = {
			definition: definitions.read,
			sourceInfo: createSyntheticSourceInfo("builtin:read", { source: "builtin" }),
		};
		expect(await gate.authorize(writeEntry, "write-1", { path: ".env", content: "x" }, undefined)).toBeUndefined();
		expect(await gate.authorize(readEntry, "read-1", { path: ".env" }, undefined)).toBeUndefined();
		expect(prompt.requests).toHaveLength(1);
		writeFileSync(join(cwd, ".env"), "TOKEN=1");

		// A read grant never authorizes a write: use a fresh gate and a read-only target.
		const outside = join(root, "outside.txt");
		writeFileSync(outside, "outside");
		const readOnlyGate = new ApprovalGate({
			cwd,
			sessionId: "grant-session-2",
			agentDir,
			settingsManager,
			getApprovalPrompt: () => prompt,
		});
		expect(await readOnlyGate.authorize(readEntry, "read-2", { path: outside }, undefined)).toBeUndefined();
		if (!prompt.requests[1]?.canRemember) throw new Error("expected a rememberable read prompt");
		expect(
			await readOnlyGate.authorize(writeEntry, "write-2", { path: outside, content: "y" }, undefined),
		).toBeUndefined();
		expect(prompt.requests).toHaveLength(3);
	});

	it("binds an exec grant to exact canonical args and never to a prefix", async () => {
		const definitions = createAllToolDefinitions(cwd);
		const settingsManager = SettingsManager.inMemory();
		const prompt = new ScriptedPrompt("session");
		const gate = new ApprovalGate({
			cwd,
			sessionId: "exec-session",
			agentDir,
			settingsManager,
			getApprovalPrompt: () => prompt,
		});
		const entry: ApprovalToolEntry = {
			definition: definitions.bash,
			sourceInfo: createSyntheticSourceInfo("builtin:bash", { source: "builtin" }),
		};
		expect(await gate.authorize(entry, "exec-1", { command: "git status" }, undefined)).toBeUndefined();
		expect(await gate.authorize(entry, "exec-2", { command: "git status" }, undefined)).toBeUndefined();
		expect(prompt.requests).toHaveLength(1);
		await gate.authorize(entry, "exec-3", { command: "git status && rm -rf build" }, undefined);
		expect(prompt.requests).toHaveLength(2);
	});
});
