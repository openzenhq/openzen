import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	defineFeatureSessionEntry,
	setFeatureSessionEntryDefinitionsForTests,
} from "../../src/core/feature-session-entries.ts";
import { FEATURE_SESSION_ENTRIES } from "../../src/core/feature-session-entries-registry.ts";
import type { JobRunContext } from "../../src/core/jobs/types.ts";
import { createHarness } from "../suite/harness.ts";
import { textResult } from "./job-test-helpers.ts";

const jobNote = defineFeatureSessionEntry({
	customType: "test.note",
	version: 1,
	schema: Type.Object({ text: Type.String() }),
	migrations: [],
});

let restoreDefinitions: () => void;

beforeEach(() => {
	restoreDefinitions = setFeatureSessionEntryDefinitionsForTests({
		...FEATURE_SESSION_ENTRIES,
		"test.note": jobNote,
	});
});

afterEach(() => {
	restoreDefinitions();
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

	it("rejects tool execution when no turn is active", async () => {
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
			// A job started outside a turn has no synthetic turn context. The same path works
			// end-to-end inside a tool call in jobs-harness.test.ts.
			const handle = harness.session.jobRegistry.start({
				kind: "core.test",
				label: "nested",
				run: async (ctx) => {
					await ctx.executeTool("echo", { text: "nested" });
					return textResult("call outcome");
				},
			});
			const outcome = await handle.wait();
			expect(outcome.status).toBe("failed");
			expect(outcome).toMatchObject({
				error: { code: "no_active_turn", message: expect.stringMatching(/active turn/) },
			});
		} finally {
			harness.cleanup();
		}
	});
});
