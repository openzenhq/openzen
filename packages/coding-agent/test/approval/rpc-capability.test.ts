import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalPromptRequest } from "../../src/core/approval.ts";
import { ApprovalGate } from "../../src/core/approval-wrapper.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
import { createAllToolDefinitions } from "../../src/core/tools/index.ts";
import { createRpcApprovalPrompt, RpcApprovalCapability } from "../../src/modes/rpc/rpc-mode.ts";

function resultText(result: { content: { type: string; text?: string }[] }): string {
	return result.content
		.filter(
			(block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string",
		)
		.map((block) => block.text)
		.join("\n");
}

describe("RPC approval capability", () => {
	let root: string;
	let cwd: string;
	let agentDir: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "openzen-rpc-approval-"));
		cwd = join(root, "workspace");
		agentDir = join(root, "agent");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("denies a prompt until the client declares support", async () => {
		const capability = new RpcApprovalCapability();
		const requests: ApprovalPromptRequest[] = [];
		const prompt = createRpcApprovalPrompt(capability, async (request) => {
			requests.push(request);
			return "once";
		});
		const definitions = createAllToolDefinitions(cwd);
		const gate = new ApprovalGate({
			cwd,
			sessionId: "rpc-undeclared",
			agentDir,
			settingsManager: SettingsManager.inMemory(),
			getApprovalPrompt: () => prompt,
		});
		const result = await gate.authorize(
			{
				definition: definitions.write,
				sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
			},
			"call",
			{ path: "inside.txt", content: "x" },
			undefined,
		);
		if (!result) throw new Error("expected a denial");
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("Decision source: headless");
		expect(requests).toHaveLength(0);
	});

	it("allows the same call after the client declares support", async () => {
		const capability = new RpcApprovalCapability();
		expect(capability.isAvailable()).toBe(false);
		const requests: ApprovalPromptRequest[] = [];
		const prompt = createRpcApprovalPrompt(capability, async (request) => {
			requests.push(request);
			return "once";
		});
		capability.setDeclared(true);
		expect(prompt.isAvailable()).toBe(true);

		const definitions = createAllToolDefinitions(cwd);
		const gate = new ApprovalGate({
			cwd,
			sessionId: "rpc-declared",
			agentDir,
			settingsManager: SettingsManager.inMemory(),
			getApprovalPrompt: () => prompt,
		});
		expect(
			await gate.authorize(
				{
					definition: definitions.write,
					sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
				},
				"call",
				{ path: "inside.txt", content: "x" },
				undefined,
			),
		).toBeUndefined();
		expect(requests).toHaveLength(1);
		expect(requests[0]?.toolName).toBe("write");
		expect(requests[0]?.details).toBe("inside.txt");
	});

	it("revoking support denies the next call", async () => {
		const capability = new RpcApprovalCapability();
		capability.setDeclared(true);
		capability.setDeclared(false);
		expect(capability.isAvailable()).toBe(false);
	});
});
