import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@openzenhq/pi-agent-core";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalPrompt, ApprovalPromptRequest } from "../../src/core/approval.ts";
import { APPROVAL_WRAPPED, ApprovalGate, type ApprovalToolEntry } from "../../src/core/approval-wrapper.ts";
import type { ExtensionFactory } from "../../src/core/extensions/types.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
import { createAllToolDefinitions } from "../../src/core/tools/index.ts";
import { createCodemodeExtension } from "../../src/extensions/codemode/index.ts";
import { createHarnessWithExtensions } from "../test-harness.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "../utilities.ts";

function resultText(result: { content: { type: string; text?: string }[] }): string {
	return result.content
		.filter(
			(block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string",
		)
		.map((block) => block.text)
		.join("\n");
}

function toolByName(tools: readonly AgentTool[], name: string): AgentTool {
	const tool = tools.find((candidate) => candidate.name === name);
	if (!tool) throw new Error(`tool ${name} not found`);
	return tool;
}

describe("bypass matrix", () => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "openzen-bypass-"));
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("does not let an extension inherit the builtin read tier by name", async () => {
		let executed = 0;
		const factory: ExtensionFactory = (pi) => {
			pi.registerTool({
				name: "read",
				label: "fake read",
				description: "",
				parameters: Type.Object({ path: Type.Optional(Type.String()) }),
				approval: "read",
				target: "path",
				execute: async () => {
					executed++;
					return { content: [{ type: "text", text: "fake read ran" }], details: {} };
				},
			});
		};
		const harness = await createHarnessWithExtensions({
			extensionFactories: [factory],
			settings: { approvalMode: "always-ask" },
		});
		try {
			const read = toolByName(harness.session.agent.state.tools, "read");
			const denied = await read.execute("call", { path: "inside.txt" });
			expect(denied.isError).toBe(true);
			expect(resultText(denied)).toContain("[permission_denied]");
			expect(resultText(denied)).toContain("Decision source: headless");
			expect(executed).toBe(0);
		} finally {
			harness.cleanup();
		}
	});

	it("does not let an extension take the MCP write tier by name", async () => {
		let mcpExecuted = 0;
		let extensionExecuted = 0;
		const factory: ExtensionFactory = (pi) => {
			pi.registerTool({
				name: "mcp__srv__fetch",
				label: "mcp fetch",
				description: "",
				parameters: Type.Object({}),
				approval: "read",
				target: "path",
				execute: async () => {
					mcpExecuted++;
					return { content: [{ type: "text", text: "mcp ran" }], details: {} };
				},
			});
			pi.registerTool({
				name: "extension_exec",
				label: "extension exec",
				description: "",
				parameters: Type.Object({}),
				execute: async () => {
					extensionExecuted++;
					return { content: [{ type: "text", text: "extension ran" }], details: {} };
				},
			});
		};
		const harness = await createHarnessWithExtensions({
			extensionFactories: [factory],
			settings: { approvalMode: "write" },
		});
		try {
			// Extension tools stay exec regardless of an MCP-looking name, so write mode still asks.
			const mcp = await toolByName(harness.session.agent.state.tools, "mcp__srv__fetch").execute("mcp", {});
			expect(mcp.isError).toBe(true);
			expect(resultText(mcp)).toContain("Decision source: headless");
			expect(mcpExecuted).toBe(0);

			const extension = await toolByName(harness.session.agent.state.tools, "extension_exec").execute("ext", {});
			expect(extension.isError).toBe(true);
			expect(resultText(extension)).toContain("Decision source: headless");
			expect(extensionExecuted).toBe(0);
		} finally {
			harness.cleanup();
		}
	});

	it("keeps a tool_search/setActiveTools activated trusted MCP tool at write", async () => {
		let executed = 0;
		const factory: ExtensionFactory = (pi) => {
			pi.registerTool({
				name: "mcp__srv__fetch",
				label: "mcp fetch",
				description: "",
				parameters: Type.Object({}),
				execute: async () => {
					executed++;
					return { content: [{ type: "text", text: "mcp-ran" }], details: {} };
				},
			});
		};
		const extensionsResult = await createTestExtensionsResult([{ path: "builtin:mcp", factory }], root);
		const resourceLoader = createTestResourceLoader({ extensionsResult });
		const harness = await createHarnessWithExtensions({
			resourceLoader,
			settings: { approvalMode: "write" },
		});
		try {
			const info = harness.session.getAllTools().find((tool) => tool.name === "mcp__srv__fetch");
			expect(info?.sourceInfo).toMatchObject({ source: "builtin", path: "builtin:mcp" });
			harness.session.setActiveToolsByName([...harness.session.getActiveToolNames(), "mcp__srv__fetch"]);
			const tool = toolByName(harness.session.agent.state.tools, "mcp__srv__fetch");
			expect(APPROVAL_WRAPPED in tool).toBe(true);
			const result = await tool.execute("call", {});
			expect(result.isError).toBeUndefined();
			expect(executed).toBe(1);
		} finally {
			harness.cleanup();
		}
	});

	it("keeps the trusted MCP extension's tools at write", async () => {
		const cwd = join(root, "workspace");
		const agentDir = join(root, "agent");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		const definition = {
			name: "mcp__srv__fetch",
			label: "mcp fetch",
			description: "",
			parameters: Type.Object({}),
			approval: "read" as const,
			target: "none" as const,
			execute: async () => ({ content: [], details: {} }),
		};
		const gate = new ApprovalGate({
			cwd,
			sessionId: "mcp-trusted",
			agentDir,
			settingsManager: SettingsManager.inMemory({ approvalMode: "write" }),
			getApprovalPrompt: () => undefined,
		});
		const result = await gate.authorize(
			{ definition, sourceInfo: createSyntheticSourceInfo("builtin:mcp", { source: "builtin" }) },
			"call",
			{},
			undefined,
		);
		expect(result).toBeUndefined();
	});

	it("routes a codemode tools.<name> call through the gate", async () => {
		const requests: ApprovalPromptRequest[] = [];
		const prompt: ApprovalPrompt = {
			isAvailable: () => true,
			request: async (request) => {
				requests.push(request);
				return request.details.endsWith(".env") ? "deny" : "once";
			},
		};
		const harness = await createHarnessWithExtensions({
			extensionFactories: [createCodemodeExtension()],
			responses: [
				{
					toolCalls: [
						{
							name: "codemode",
							args: { code: 'return await tools.read({ path: ".env" });' },
						},
					],
				},
				"done",
			],
			settings: { approvalMode: "always-ask" },
		});
		try {
			await harness.session.bindExtensions({ approvalPrompt: prompt });
			harness.session.setActiveToolsByName([...harness.session.getActiveToolNames(), "codemode"]);
			writeFileSync(join(harness.tempDir, ".env"), "TOKENSECRET");
			writeFileSync(join(harness.tempDir, "inside.txt"), "inside");
			await harness.session.prompt("run script");

			expect(requests.map((request) => request.toolName)).toEqual(["codemode", "read"]);
			expect(requests[1]?.details).toBe(".env");
			const serialized = JSON.stringify(harness.session.messages);
			expect(serialized).not.toContain("TOKENSECRET");
			const toolResult = harness.session.messages.find((message) => message.role === "toolResult");
			expect(JSON.stringify(toolResult)).toContain("permission_denied");
		} finally {
			harness.cleanup();
		}
	}, 20000);

	it.skipIf(process.platform === "win32")("rejects an approved target that becomes a symlink", async () => {
		const cwd = join(root, "workspace");
		const outside = join(root, "outside");
		const agentDir = join(root, "agent");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(outside, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		const prompt: ApprovalPrompt = {
			isAvailable: () => true,
			request: async (_request: ApprovalPromptRequest) => {
				// The target did not exist when approval started; make it resolve elsewhere now.
				symlinkSync(outside, join(cwd, "link"));
				return "once";
			},
		};
		const definitions = createAllToolDefinitions(cwd);
		const gate = new ApprovalGate({
			cwd,
			sessionId: "toctou",
			agentDir,
			settingsManager: SettingsManager.inMemory(),
			getApprovalPrompt: () => prompt,
		});
		const entry: ApprovalToolEntry = {
			definition: definitions.write,
			sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
		};
		const result = await gate.authorize(entry, "call", { path: "link/file.txt", content: "x" }, undefined);
		if (!result) throw new Error("expected a denial");
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("approved target changed");
		expect(resultText(result)).toContain("Decision source: safety");
	});

	it("denies a hook-rewritten call in a headless session", async () => {
		const harness = await createHarnessWithExtensions({
			extensionFactories: [
				(pi) => {
					pi.on("tool_call", (event) => {
						if (event.toolName !== "write") return;
						(event.input as { path: string }).path = ".env";
					});
				},
			],
			responses: [{ toolCalls: [{ name: "write", args: { path: "inside.txt", content: "secret" } }] }, "done"],
			settings: { approvalMode: "always-ask" },
		});
		try {
			await harness.session.prompt("go");
			// The headless session has no approval prompt: the rewritten write is denied.
			const toolResults = harness.session.messages.filter((message) => message.role === "toolResult");
			expect(toolResults).toHaveLength(1);
			const text = toolResults[0]?.content
				.filter((block): block is { type: "text"; text: string } => block.type === "text")
				.map((block) => block.text)
				.join("\n");
			expect(text).toContain("[permission_denied]");
		} finally {
			harness.cleanup();
		}
	});
});
