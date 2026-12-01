export type ToolName = "read" | "bash" | "powershell" | "edit" | "write" | "grep" | "find" | "ls";

export const allToolNames: Set<ToolName> = new Set([
	"read",
	"bash",
	"powershell",
	"edit",
	"write",
	"grep",
	"find",
	"ls",
]);

export type BuiltinToolApproval = "read" | "write" | "exec";

/**
 * Declarative approval tier for every builtin tool. This is the single source
 * of truth that the W3 approval wrapper must consume; the runtime is not
 * wired in W0.
 */
export const BUILTIN_TOOL_APPROVALS = {
	read: "read",
	bash: "exec",
	powershell: "exec",
	edit: "write",
	write: "write",
	grep: "read",
	find: "read",
	ls: "read",
} as const satisfies Record<ToolName, BuiltinToolApproval>;
