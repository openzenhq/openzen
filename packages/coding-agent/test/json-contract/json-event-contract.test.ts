import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fauxAssistantMessage, fauxToolCall } from "@openzenhq/pi-ai";
import { Compile } from "typebox/compile";
import { describe, expect, it } from "vitest";
import { renderConfigSchemas } from "../../scripts/generate-schemas.ts";
import { SITE_URL } from "../../src/config.ts";
import type { AgentSessionEvent } from "../../src/core/agent-session.ts";
import { JSON_EVENT_SCHEMA_VERSION, toJsonEvent } from "../../src/modes/json-event.ts";

const fixtureDirectory = fileURLToPath(new URL("./fixtures", import.meta.url));

function fixtureNames(): string[] {
	return readdirSync(fixtureDirectory)
		.filter((name) => name.endsWith(".jsonl"))
		.sort();
}

function readFixture(name: string): Array<Record<string, unknown>> {
	return readFileSync(join(fixtureDirectory, name), "utf-8")
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function compiledSchema() {
	const text = renderConfigSchemas().get("schemas/json-events-v1.schema.json");
	if (!text) throw new Error("json-events-v1.schema.json is missing from the generated schemas");
	return Compile(JSON.parse(text));
}

describe("versioned JSON event contract", () => {
	it("publishes a v1 schema artifact with a stable id", () => {
		const text = renderConfigSchemas().get("schemas/json-events-v1.schema.json");
		expect(text).toBeDefined();
		const schema = JSON.parse(text ?? "") as { $id?: string };
		expect(JSON_EVENT_SCHEMA_VERSION).toBe(1);
		expect(schema.$id).toBe(`${SITE_URL}/schemas/json-events-v1.schema.json`);
	});

	it("ships three to five golden fixtures", () => {
		const names = fixtureNames();
		expect(names.length).toBeGreaterThanOrEqual(3);
		expect(names.length).toBeLessThanOrEqual(5);
	});

	it.each(fixtureNames())("validates every line of %s", (name) => {
		const validator = compiledSchema();
		const lines = readFixture(name);
		expect(lines.length).toBeGreaterThan(0);
		for (const line of lines) {
			expect(typeof line.type).toBe("string");
			expect(validator.Check(line), JSON.stringify(line)).toBe(true);
		}
	});

	it("keeps the stable fields of tool events", () => {
		const [start, end] = readFixture("tool-call.jsonl");
		expect(start).toMatchObject({
			type: "tool_execution_start",
			toolCallId: "call-1",
			toolName: "read",
		});
		expect(end).toMatchObject({
			type: "tool_execution_end",
			toolCallId: "call-1",
			toolName: "read",
			isError: false,
		});
	});

	it("keeps a denied tool result machine-readable", () => {
		const [, end] = readFixture("permission-denied.jsonl");
		expect(end).toMatchObject({
			type: "tool_execution_end",
			toolName: "write",
			isError: true,
		});
		const result = end?.result as { details?: { toolError?: { code?: string } } } | undefined;
		expect(result?.details?.toolError?.code).toBe("permission_denied");
	});

	it("strips cumulative partial snapshots from text updates", () => {
		const message = fauxAssistantMessage("hi");
		const event: AgentSessionEvent = {
			type: "message_update",
			message,
			assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hi", partial: message },
		};

		const json = toJsonEvent(event);

		expect(json.assistantMessageEvent).toMatchObject({ type: "text_delta", contentIndex: 0, delta: "hi" });
		expect(json.assistantMessageEvent).not.toHaveProperty("partial");
		expect(compiledSchema().Check(JSON.parse(JSON.stringify(json)))).toBe(true);
	});

	it("keeps tool-call ids and names while stripping partial snapshots", () => {
		const message = fauxAssistantMessage([fauxToolCall("clock", {})], { stopReason: "toolUse" });
		const event: AgentSessionEvent = {
			type: "message_update",
			message,
			assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, partial: message },
		};

		const json = toJsonEvent(event);
		const call = message.content[0];
		if (call?.type !== "toolCall") throw new Error("expected a tool call in the fixture message");
		if (json.assistantMessageEvent.type !== "toolcall_start") throw new Error("expected a toolcall_start event");

		expect(json.assistantMessageEvent.id).toBe(call.id);
		expect(json.assistantMessageEvent.toolName).toBe("clock");
		expect(json.assistantMessageEvent).not.toHaveProperty("partial");
		expect(compiledSchema().Check(JSON.parse(JSON.stringify(json)))).toBe(true);
	});
});
