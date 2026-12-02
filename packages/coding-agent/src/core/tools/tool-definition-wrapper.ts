import type { AgentTool, AgentToolResult, AgentToolUpdateCallback } from "@openzenhq/pi-agent-core";
import type { Static, TSchema } from "typebox";
import type { ExtensionToolContext, ToolDefinition } from "../extensions/types.ts";

/**
 * An `AgentTool` with a TypeBox parameter schema whose `execute` and `prepareArguments` are typed by TypeBox's
 * `Static`, as the built-in tools are (pi-agent-core types `params` through pi-schema, which maps only the common
 * TypeBox kinds). Spreads into a `ToolDefinition` of the same schema.
 */
export type TypeBoxAgentTool<TParams extends TSchema = TSchema, TDetails = any> = Omit<
	AgentTool<TParams, TDetails>,
	"prepareArguments" | "execute"
> & {
	prepareArguments?: (args: unknown) => Static<TParams>;
	execute: (
		toolCallId: string,
		params: Static<TParams>,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<TDetails>,
	) => Promise<AgentToolResult<TDetails>>;
};

/** Creates the context for one tool call. */
export type ToolContextFactory = (toolCallId: string, signal: AbortSignal | undefined) => ExtensionToolContext;

/**
 * Declarative approval metadata carried onto the wrapped `AgentTool`. The approval gate also reads
 * the `ToolDefinition` directly; the copy keeps SDK callers and tool introspection consistent.
 */
export type ApprovalToolMetadata = Pick<
	ToolDefinition,
	"approval" | "target" | "formatApprovalDetails" | "approvalCacheTargets" | "approvalRestrictionPaths"
>;

function approvalMetadata(definition: ToolDefinition<any, any>): ApprovalToolMetadata {
	return {
		...(definition.approval === undefined ? {} : { approval: definition.approval }),
		...(definition.target === undefined ? {} : { target: definition.target }),
		...(definition.formatApprovalDetails === undefined
			? {}
			: { formatApprovalDetails: definition.formatApprovalDetails }),
		...(definition.approvalCacheTargets === undefined
			? {}
			: { approvalCacheTargets: definition.approvalCacheTargets }),
		...(definition.approvalRestrictionPaths === undefined
			? {}
			: { approvalRestrictionPaths: definition.approvalRestrictionPaths }),
	};
}

/** An `AgentTool` produced from a `ToolDefinition`, including its declarative approval metadata. */
export type WrappedToolDefinition<TDetails = unknown> = AgentTool<any, TDetails> & ApprovalToolMetadata;

/** Wrap a ToolDefinition into an AgentTool for the core runtime. */
export function wrapToolDefinition<TDetails = unknown>(
	definition: ToolDefinition<any, TDetails>,
	ctxFactory?: ToolContextFactory,
): WrappedToolDefinition<TDetails> {
	return {
		name: definition.name,
		label: definition.label,
		description: definition.description,
		parameters: definition.parameters,
		outputSchema: definition.outputSchema,
		constrainedSampling: definition.constrainedSampling,
		prepareArguments: definition.prepareArguments,
		executionMode: definition.executionMode,
		...approvalMetadata(definition),
		execute: (toolCallId, params, signal, onUpdate, ctx?: ExtensionToolContext) =>
			definition.execute(
				toolCallId,
				params,
				signal,
				onUpdate,
				ctx ?? (ctxFactory?.(toolCallId, signal) as ExtensionToolContext),
			),
	};
}

/** Wrap multiple ToolDefinitions into AgentTools for the core runtime. */
export function wrapToolDefinitions(
	definitions: ToolDefinition<any, any>[],
	ctxFactory?: ToolContextFactory,
): WrappedToolDefinition[] {
	return definitions.map((definition) => wrapToolDefinition(definition, ctxFactory));
}

/**
 * Synthesize a minimal ToolDefinition from an AgentTool.
 *
 * This keeps AgentSession's internal registry definition-first even when a caller
 * provides plain AgentTool overrides that do not include prompt metadata or renderers.
 */
export function createToolDefinitionFromAgentTool(tool: AgentTool<any>): ToolDefinition<any, unknown> {
	return {
		name: tool.name,
		label: tool.label,
		description: tool.description,
		parameters: tool.parameters as any,
		outputSchema: tool.outputSchema,
		constrainedSampling: tool.constrainedSampling,
		prepareArguments: tool.prepareArguments,
		executionMode: tool.executionMode,
		execute: async (toolCallId, params, signal, onUpdate) => tool.execute(toolCallId, params, signal, onUpdate),
	};
}
