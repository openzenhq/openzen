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
 * of truth that the W3 approval wrapper consumes for built-in source info.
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

export type BuiltinToolTarget = "path" | "command" | "none";

/**
 * How each builtin derives its approval target. The foundation guard rejects a
 * `read` or `write` tool whose target cannot be derived; the runtime treats
 * such a tool as `exec` instead of falling back to a tool-level `*`.
 */
export const BUILTIN_TOOL_TARGETS = {
	read: "path",
	bash: "command",
	powershell: "command",
	edit: "path",
	write: "path",
	grep: "path",
	find: "path",
	ls: "path",
} as const satisfies Record<ToolName, BuiltinToolTarget>;
