import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { defineFeatureSessionEntry } from "../../src/core/feature-session-entries.ts";
import type { JobRunContext } from "../../src/core/jobs/types.ts";
import { createHarness } from "../suite/harness.ts";
import { textResult } from "./job-test-helpers.ts";

const jobNote = defineFeatureSessionEntry({
	customType: "test.note",
	version: 1,
	schema: Type.Object({ text: Type.String() }),
	migrations: [],
});

describe("job run context", () => {
	it("binds the session, paths, settings, model, session facade, and progress", async () => {
		const harness = await createHarness();
		try {
			let seen: JobRunContext | undefined;
			const handle = harness.session.jobRegistry.start({
				kind: "core.test",
				label: "context",
				run: (ctx) => {
					seen = ctx;
					ctx.reportProgress({ message: "working", percent: 10 });
					const entryId = ctx.session.append(jobNote, { text: "from job" });
					expect(ctx.session.entries(jobNote).entries.map((entry) => entry.data.text)).toEqual(["from job"]);
					ctx.ui.notify("job notice");
					return textResult(entryId);
				},
			});
			const outcome = await handle.wait();
			expect(outcome.status).toBe("completed");

			expect(seen).toBeDefined();
			expect(seen?.cwd).toBe(harness.tempDir);
			expect(seen?.agentDir).toBe(harness.tempDir);
			expect(seen?.session.id).toBe(harness.session.sessionId);
			expect(seen?.session.file).toBe(harness.session.sessionFile);
			expect(seen?.settings).toEqual(harness.settingsManager.getSettings());
			expect(seen?.model?.id).toBe(harness.getModel().id);
			expect(harness.eventsOfType("entry_appended")).toHaveLength(1);
			expect(harness.session.jobRegistry.get(handle.id)).toBe(handle);
		} finally {
			harness.cleanup();
		}
	});

	it("exposes tool execution through the same nested-call path", async () => {
		const harness = await createHarness({
			tools: [
				{
					name: "echo",
					label: "Echo",
					description: "echo",
					parameters: Type.Object({ text: Type.String() }),
					execute: async (_toolCallId, params) => textResult((params as { text: string }).text),
				},
			],
			initialActiveToolNames: ["echo"],
		});
		try {
			// A job started outside a tool call has no assistant message, so the nested path
			// reports that it cannot issue the call. The same path is exercised end-to-end in
			// jobs-harness.test.ts; here it must return an outcome instead of throwing.
			const handle = harness.session.jobRegistry.start({
				kind: "core.test",
				label: "nested",
				run: async (ctx) => {
					const outcome = await ctx.executeTool("echo", { text: "nested" });
					return textResult(outcome.isError ? "error outcome" : "call outcome");
				},
			});
			const outcome = await handle.wait();
			expect(outcome.status).toBe("completed");
			expect(outcome).toMatchObject({ result: { content: [{ type: "text", text: "error outcome" }] } });
		} finally {
			harness.cleanup();
		}
	});
});
