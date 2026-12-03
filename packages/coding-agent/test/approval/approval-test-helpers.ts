import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import type { ApprovalChoice, ApprovalPrompt, ApprovalPromptRequest } from "../../src/core/approval.ts";
import type { ApprovalToolEntry } from "../../src/core/approval-wrapper.ts";
import type { ToolDefinition } from "../../src/core/extensions/types.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";

export class ScriptedPrompt implements ApprovalPrompt {
	readonly requests: ApprovalPromptRequest[] = [];
	available = true;
	private readonly choice: ApprovalChoice | ((request: ApprovalPromptRequest) => ApprovalChoice);

	constructor(choice: ApprovalChoice | ((request: ApprovalPromptRequest) => ApprovalChoice) = "once") {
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

export function makeTool(overrides: Partial<ToolDefinition> & Pick<ToolDefinition, "name">): ToolDefinition {
	return {
		label: overrides.name,
		description: "",
		parameters: Type.Object({}),
		execute: async () => ({ content: [], details: {} }),
		...overrides,
	};
}

export function builtinEntry(definition: ToolDefinition, name = definition.name): ApprovalToolEntry {
	return { definition, sourceInfo: createSyntheticSourceInfo(`builtin:${name}`, { source: "builtin" }) };
}

export function inlineEntry(definition: ToolDefinition, name = definition.name): ApprovalToolEntry {
	return { definition, sourceInfo: createSyntheticSourceInfo(`<inline:${name}>`, { source: "inline" }) };
}

export function resultText(result: { content: { type: string; text?: string }[] }): string {
	return result.content
		.filter(
			(block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string",
		)
		.map((block) => block.text)
		.join("\n");
}

export function makeDirs(prefix: string): { root: string; cwd: string; agentDir: string } {
	const root = mkdtempSync(join(tmpdir(), prefix));
	const cwd = join(root, "workspace");
	const agentDir = join(root, "agent");
	mkdirSync(cwd, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	return { root, cwd, agentDir };
}
