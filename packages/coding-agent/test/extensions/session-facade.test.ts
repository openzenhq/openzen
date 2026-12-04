import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentToolResult, ExtensionAPI, ExtensionToolContext } from "../../src/core/extensions/types.ts";
import {
	defineFeatureSessionEntry,
	setFeatureSessionEntryDefinitionsForTests,
} from "../../src/core/feature-session-entries.ts";
import { FEATURE_SESSION_ENTRIES } from "../../src/core/feature-session-entries-registry.ts";
import { createHarness } from "../suite/harness.ts";

const noteEntry = defineFeatureSessionEntry({
	customType: "fixture.note",
	version: 1,
	schema: Type.Object({ text: Type.String() }),
	migrations: [],
});

let restoreDefinitions: () => void;

beforeEach(() => {
	restoreDefinitions = setFeatureSessionEntryDefinitionsForTests({
		...FEATURE_SESSION_ENTRIES,
		"fixture.note": noteEntry,
	});
});

afterEach(() => {
	restoreDefinitions();
});

function readPayload(result: AgentToolResult<unknown>): Record<string, unknown> {
	const text = result.content.find((block): block is { type: "text"; text: string } => block.type === "text")?.text;
	if (text === undefined) throw new Error("expected text result");
	const parsed: unknown = JSON.parse(text);
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("expected object");
	return parsed as Record<string, unknown>;
}

function facadeExtension(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "facade_probe",
		label: "Facade probe",
		description: "Exercise the session facade.",
		parameters: Type.Object({ text: Type.String() }),
		approval: "exec",
		target: "none",
		execute: async (
			_toolCallId,
			params,
			_signal,
			_onUpdate,
			ctx: ExtensionToolContext,
		): Promise<AgentToolResult<unknown>> => {
			const entryId = ctx.session.append(noteEntry, { text: params.text });
			ctx.session.setName("Facade Session");
			ctx.session.setLabel(entryId, "probe");
			const read = ctx.session.entries(noteEntry);
			return {
				content: [
					{
						type: "text",
						text: JSON.stringify({
							entryId,
							texts: read.entries.map((entry) => entry.data.text),
							name: ctx.session.getName(),
							label: ctx.session.getLabel(entryId),
							id: ctx.session.id,
							file: ctx.session.file ?? null,
							cwd: ctx.session.cwd,
						}),
					},
				],
				details: {},
			};
		},
	});
}

describe("extension session facade", () => {
	it("delegates entries, names, labels, and session facts", async () => {
		const harness = await createHarness({ extensionFactories: [facadeExtension] });
		try {
			const ctx = harness.session.extensionRunner.createToolContext("call-1", undefined);
			const definition = harness.session.getToolDefinition("facade_probe");
			if (!definition) throw new Error("facade_probe not registered");

			const result = await definition.execute("call-1", { text: "hello" }, undefined, undefined, ctx);
			const payload = readPayload(result);

			expect(payload.texts).toEqual(["hello"]);
			expect(payload.name).toBe("Facade Session");
			expect(payload.label).toBe("probe");
			expect(payload.id).toBe(harness.session.sessionId);
			expect(payload.cwd).toBe(harness.tempDir);
			expect(payload.file).toBeNull();
			expect(harness.sessionManager.getSessionName()).toBe("Facade Session");
			expect(harness.eventsOfType("entry_appended")).toHaveLength(1);

			const entry = harness.sessionManager
				.getEntries()
				.find((candidate) => candidate.type === "custom" && candidate.customType === noteEntry.customType);
			expect(entry).toMatchObject({
				type: "custom",
				customType: "fixture.note",
				schemaVersion: 1,
				data: { text: "hello" },
			});
			if (entry) expect(harness.sessionManager.getLabel(entry.id)).toBe("probe");
		} finally {
			harness.cleanup();
		}
	});

	it("validates appends and clears names and labels", async () => {
		const harness = await createHarness({ extensionFactories: [facadeExtension] });
		try {
			const ctx = harness.session.extensionRunner.createToolContext("call-2", undefined);
			expect(() => ctx.session.append(noteEntry, { text: 42 as unknown as string })).toThrow(/Invalid data/);

			ctx.session.setName("Named");
			expect(harness.sessionManager.getSessionName()).toBe("Named");
			ctx.session.setName(undefined);
			expect(harness.sessionManager.getSessionName()).toBeUndefined();

			const messageId = harness.sessionManager.appendMessage({
				role: "user",
				content: "label me",
				timestamp: Date.now(),
			});
			ctx.session.setLabel(messageId, "first");
			expect(ctx.session.getLabel(messageId)).toBe("first");
			ctx.session.setLabel(messageId, undefined);
			expect(ctx.session.getLabel(messageId)).toBeUndefined();
		} finally {
			harness.cleanup();
		}
	});

	it("keeps the read-only session manager separate from the facade", async () => {
		const harness = await createHarness();
		try {
			const ctx = harness.session.extensionRunner.createToolContext("call-3", undefined);
			expect(ctx.sessionManager).toBe(harness.sessionManager);
			expect(harness.eventsOfType("entry_appended")).toEqual([]);
		} finally {
			harness.cleanup();
		}
	});

	it("invalidates a captured facade after session disposal", async () => {
		const harness = await createHarness();
		const ctx = harness.session.extensionRunner.createToolContext("call-4", undefined);
		const facade = ctx.session;
		expect(facade.id).toBe(harness.session.sessionId);

		harness.session.dispose();
		expect(() => ctx.session).toThrow(/stale/);
		expect(() => facade.id).toThrow(/stale/);
		expect(() => facade.append(noteEntry, { text: "late" })).toThrow(/stale/);
		harness.cleanup();
	});
});
