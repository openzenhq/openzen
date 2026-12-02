/**
 * Stable tool error codes. Callers switch on the code, not on prose.
 */

import type { AgentToolResult } from "@openzenhq/pi-agent-core";

export type ToolErrorCode = "permission_denied" | "stale_file" | "tool_timeout" | "tool_cancelled";

export interface ToolErrorInfo {
	code: ToolErrorCode;
	/** Decision source for `permission_denied`; omitted for tool failures. */
	source?: string;
	/** Policy key for `permission_denied`; omitted for tool failures. */
	policyKey?: string;
}

/** Fixed sentence that keeps the model from retrying a denied call through another route. */
export const NO_ALTERNATE_ROUTE_SENTENCE =
	"No alternate route may be used: do not retry this call through another tool, shell command, or extension.";

export interface CodedToolError extends Error {
	readonly code: ToolErrorCode;
	readonly toolError: ToolErrorInfo;
}

class ToolError extends Error implements CodedToolError {
	readonly code: ToolErrorCode;
	readonly toolError: ToolErrorInfo;

	constructor(code: ToolErrorCode, message: string, info?: Omit<ToolErrorInfo, "code">) {
		super(message);
		this.name = "ToolError";
		this.code = code;
		this.toolError = { code, ...info };
	}
}

/** Create an error that keeps its stable code through the tool pipeline. */
export function createToolError(
	code: ToolErrorCode,
	message: string,
	info?: Omit<ToolErrorInfo, "code">,
): CodedToolError {
	return new ToolError(code, message, info);
}

export function isCodedToolError(error: unknown): error is CodedToolError {
	if (!(error instanceof Error)) return false;
	const candidate = error as Error & { code?: unknown; toolError?: unknown };
	return (
		candidate.code === "permission_denied" ||
		candidate.code === "stale_file" ||
		candidate.code === "tool_timeout" ||
		candidate.code === "tool_cancelled"
	);
}

/** Structured error result for the model. The text carries the code and any provenance. */
export function toolErrorResult(
	code: ToolErrorCode,
	message: string,
	info?: Omit<ToolErrorInfo, "code">,
): AgentToolResult<unknown> {
	const provenance =
		info?.source === undefined && info?.policyKey === undefined
			? ""
			: `\nDecision source: ${info.source ?? "unknown"}\nPolicy: ${info.policyKey ?? "unknown"}`;
	const route = code === "permission_denied" ? `\n${NO_ALTERNATE_ROUTE_SENTENCE}` : "";
	return {
		content: [{ type: "text", text: `[${code}] ${message}${provenance}${route}` }],
		details: { toolError: { code, ...info } },
		isError: true,
	};
}
