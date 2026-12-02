import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@openzenhq/pi-agent-core";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalGate, wrapToolWithApproval } from "../../src/core/approval-wrapper.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
import { createBashToolDefinition } from "../../src/core/tools/bash.ts";
import { createEditToolDefinition } from "../../src/core/tools/edit.ts";
import { createAllToolDefinitions } from "../../src/core/tools/index.ts";
import { wrapToolDefinition } from "../../src/core/tools/tool-definition-wrapper.ts";
import { createToolError, isCodedToolError, NO_ALTERNATE_ROUTE_SENTENCE } from "../../src/core/tools/tool-errors.ts";

function resultText(result: { content: { type: string; text?: string }[] }): string {
	return result.content
		.filter(
			(block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string",
		)
		.map((block) => block.text)
		.join("\n");
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
	try {
		await promise;
		return undefined;
	} catch (error) {
		return isCodedToolError(error) ? error.code : undefined;
	}
}

describe("stable tool error codes", () => {
	let root: string;
	let cwd: string;
	let agentDir: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "openzen-tool-errors-"));
		cwd = join(root, "workspace");
		agentDir = join(root, "agent");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(join(cwd, "file.txt"), "hello");
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("marks a shell timeout as tool_timeout and an abort as tool_cancelled", async () => {
		const timeoutTool = wrapToolDefinition(
			createBashToolDefinition(cwd, {
				operations: {
					exec: async () => {
						throw new Error("timeout:1");
					},
				},
			}),
		);
		expect(await codeOf(timeoutTool.execute("timeout", { command: "sleep 2", timeout: 1 }))).toBe("tool_timeout");

		const abortedTool = wrapToolDefinition(
			createBashToolDefinition(cwd, {
				operations: {
					exec: async () => {
						throw new Error("aborted");
					},
				},
			}),
		);
		expect(await codeOf(abortedTool.execute("abort", { command: "sleep 2" }))).toBe("tool_cancelled");
	});

	it("marks a stale edit as stale_file", async () => {
		const file = join(cwd, "file.txt");
		const edit = wrapToolDefinition(
			createEditToolDefinition(cwd, {
				operations: {
					access: async () => {},
					readFile: async (path) => {
						const buffer = readFileSync(path);
						// Change the file after the tool captured its pre-read signature.
						writeFileSync(path, `${buffer.toString("utf8")}changed`);
						return buffer;
					},
					writeFile: async () => {},
				},
			}),
		);
		expect(await codeOf(edit.execute("stale", { path: file, edits: [{ oldText: "hello", newText: "bye" }] }))).toBe(
			"stale_file",
		);
	});

	it("carries permission_denied provenance and the no-alternate-route sentence", async () => {
		const definitions = createAllToolDefinitions(cwd);
		const gate = new ApprovalGate({
			cwd,
			sessionId: "errors",
			agentDir,
			settingsManager: SettingsManager.inMemory(),
			getApprovalPrompt: () => undefined,
		});
		const result = await gate.authorize(
			{
				definition: definitions.write,
				sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
			},
			"denied",
			{ path: "file.txt", content: "x" },
			undefined,
		);
		if (!result) throw new Error("expected a denial");
		const text = resultText(result);
		expect(text.startsWith("[permission_denied]")).toBe(true);
		expect(text).toContain("Decision source: headless");
		expect(text).toContain("Policy: builtin:write");
		expect(text).toContain(NO_ALTERNATE_ROUTE_SENTENCE);
		expect(result.details).toMatchObject({ toolError: { code: "permission_denied", source: "headless" } });
	});

	it("converts a coded tool failure into a structured result through the wrapper", async () => {
		const definitions = createAllToolDefinitions(cwd);
		const failing: AgentTool = {
			name: "bash",
			label: "bash",
			description: "",
			parameters: Type.Object({}),
			execute: async () => {
				throw createToolError("tool_timeout", "timed out");
			},
		};
		const gate = new ApprovalGate({
			cwd,
			sessionId: "wrapped-error",
			agentDir,
			settingsManager: SettingsManager.inMemory({ approvalMode: "yolo" }),
			getApprovalPrompt: () => undefined,
		});
		const wrapped = wrapToolWithApproval(
			failing,
			{
				definition: definitions.bash,
				sourceInfo: createSyntheticSourceInfo("builtin:bash", { source: "builtin" }),
			},
			gate,
		);
		const result = await wrapped.execute("call", {});
		expect(result.isError).toBe(true);
		expect(resultText(result)).toContain("[tool_timeout]");
		expect(result.details).toMatchObject({ toolError: { code: "tool_timeout" } });
	});
});
