import type { Usage } from "@openzenhq/pi-ai";
import { type TSchema, Type } from "typebox";
import type { AgentSessionEvent } from "../core/agent-session.ts";

/** Version of the `--mode json` wire contract. Bump only with a generated vN schema artifact. */
export const JSON_EVENT_SCHEMA_VERSION = 1;

const reasonSchema = Type.Union([Type.Literal("manual"), Type.Literal("threshold"), Type.Literal("overflow")]);

function eventSchema(type: string, properties: Record<string, TSchema> = {}): TSchema {
	return Type.Object({ type: Type.Literal(type), ...properties }, { additionalProperties: true });
}

/** Versioned wire schema for `--mode json`: the session header line followed by session events. */
export const JsonEventSchema = Type.Union([
	Type.Object(
		{
			type: Type.Literal("session"),
			version: Type.Optional(Type.Integer({ minimum: 1 })),
			id: Type.String(),
			timestamp: Type.String(),
			cwd: Type.String(),
			parentSession: Type.Optional(Type.String()),
			continuationOf: Type.Optional(Type.String()),
		},
		{ additionalProperties: true },
	),
	eventSchema("agent_start"),
	eventSchema("agent_end", { messages: Type.Unknown(), willRetry: Type.Boolean() }),
	eventSchema("agent_settled", { aborted: Type.Boolean() }),
	eventSchema("turn_start"),
	eventSchema("turn_end", { message: Type.Unknown(), toolResults: Type.Unknown() }),
	eventSchema("message_start", { message: Type.Unknown() }),
	eventSchema("message_update", { usage: Type.Unknown(), assistantMessageEvent: Type.Unknown() }),
	eventSchema("message_end", { message: Type.Unknown() }),
	eventSchema("tool_execution_start", {
		toolCallId: Type.String(),
		toolName: Type.String(),
		args: Type.Unknown(),
		parentToolCallId: Type.Optional(Type.String()),
	}),
	eventSchema("tool_execution_update", {
		toolCallId: Type.String(),
		toolName: Type.String(),
		args: Type.Unknown(),
		partialResult: Type.Unknown(),
		parentToolCallId: Type.Optional(Type.String()),
	}),
	eventSchema("tool_execution_end", {
		toolCallId: Type.String(),
		toolName: Type.String(),
		result: Type.Unknown(),
		isError: Type.Boolean(),
		durationMs: Type.Optional(Type.Number()),
		parentToolCallId: Type.Optional(Type.String()),
	}),
	eventSchema("queue_update", {
		steering: Type.Array(Type.String()),
		followUp: Type.Array(Type.String()),
	}),
	eventSchema("compaction_start", { reason: reasonSchema }),
	eventSchema("compaction_end", {
		reason: reasonSchema,
		result: Type.Unknown(),
		aborted: Type.Boolean(),
		willRetry: Type.Boolean(),
		errorMessage: Type.Optional(Type.String()),
	}),
	eventSchema("entry_appended", { entry: Type.Unknown() }),
	eventSchema("session_info_changed", { name: Type.Optional(Type.String()) }),
	eventSchema("thinking_level_changed", { level: Type.String() }),
	eventSchema("auto_retry_start", {
		attempt: Type.Number(),
		maxAttempts: Type.Number(),
		delayMs: Type.Number(),
		errorMessage: Type.String(),
	}),
	eventSchema("auto_retry_end", {
		success: Type.Boolean(),
		attempt: Type.Number(),
		finalError: Type.Optional(Type.String()),
	}),
	eventSchema("summarization_retry_scheduled", {
		attempt: Type.Number(),
		maxAttempts: Type.Number(),
		delayMs: Type.Number(),
		errorMessage: Type.String(),
	}),
	eventSchema("summarization_retry_attempt_start", {
		source: Type.String(),
		reason: Type.Optional(reasonSchema),
	}),
	eventSchema("summarization_retry_finished"),
	eventSchema("bash_execution_update", { id: Type.Optional(Type.String()), delta: Type.String() }),
]);

type WithoutPartial<T> = T extends { partial: unknown } ? Omit<T, "partial"> : T;

type ToJsonAssistantMessageEvent<T> = T extends { type: "toolcall_start"; partial: unknown }
	? WithoutPartial<T> & { id: string; toolName: string }
	: WithoutPartial<T>;

type MessageUpdateEvent = Extract<AgentSessionEvent, { type: "message_update" }>;
type JsonMessageUpdateEvent = {
	type: "message_update";
	usage: Usage;
	assistantMessageEvent: ToJsonAssistantMessageEvent<MessageUpdateEvent["assistantMessageEvent"]>;
};

/** Session event shape emitted by the JSON and RPC stdout protocols. */
export type JsonAgentSessionEvent = Exclude<AgentSessionEvent, { type: "message_update" }> | JsonMessageUpdateEvent;

function toJsonAssistantMessageEvent(
	event: MessageUpdateEvent["assistantMessageEvent"],
): JsonMessageUpdateEvent["assistantMessageEvent"] {
	if (event.type === "toolcall_start") {
		const toolCall = event.partial.content[event.contentIndex];
		if (toolCall?.type !== "toolCall") {
			throw new Error(`toolcall_start content at index ${event.contentIndex} is not a tool call`);
		}
		const { partial: _partial, ...deltaEvent } = event;
		return { ...deltaEvent, id: toolCall.id, toolName: toolCall.name };
	}

	if (!("partial" in event)) {
		return event;
	}

	const { partial: _partial, ...deltaEvent } = event;
	return deltaEvent;
}

/**
 * Remove cumulative assistant snapshots from streaming wire events.
 * `message_start` provides the initial message, deltas build it, and
 * `message_end` provides the final authoritative message. Cumulative usage,
 * tool-call ids, and tool names remain available because their size is constant.
 */
export function toJsonEvent(event: MessageUpdateEvent): JsonMessageUpdateEvent;
export function toJsonEvent(event: AgentSessionEvent): JsonAgentSessionEvent;
export function toJsonEvent(event: AgentSessionEvent): JsonAgentSessionEvent {
	if (event.type !== "message_update") {
		return event;
	}
	if (event.message.role !== "assistant") {
		throw new Error("message_update message is not an assistant message");
	}

	return {
		type: "message_update",
		usage: event.message.usage,
		assistantMessageEvent: toJsonAssistantMessageEvent(event.assistantMessageEvent),
	};
}
