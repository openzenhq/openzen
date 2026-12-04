import { Type } from "typebox";
import type { ExtensionAPI, UIPromptKind } from "../../../src/core/extensions/types.ts";
import type { JobResult, JobRunContext } from "../../../src/core/jobs/types.ts";
import type { FeatureManifest } from "../../../src/extensions/feature-manifest.ts";
import type { FeatureModule } from "../../../src/extensions/index.ts";
import { fixtureNoteEntry } from "./entries.ts";
import { fixtureSettings } from "./settings.ts";

const execTool = { approval: "exec", target: "none" } as const;

/** Set when a nested fixture tool observes the job's cancel/timeout signal. */
export const fixtureNestedAborts: string[] = [];

/** UI prompt events observed by the fixture extension. */
export const fixtureUIPromptEvents: Array<{ type: "start" | "end"; kind: UIPromptKind }> = [];

function text(value: string) {
	return { content: [{ type: "text" as const, text: value }], details: {} };
}

function runFixtureJob(ctx: JobRunContext, delayMs: number): Promise<JobResult> {
	return new Promise<JobResult>((resolve, reject) => {
		const timer = setTimeout(() => {
			ctx.reportProgress({ message: "finishing" });
			resolve({ content: [{ type: "text", text: "fixture job done" }], details: { kind: "fixture" } });
		}, delayMs);
		ctx.signal.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				reject(new Error("fixture job aborted"));
			},
			{ once: true },
		);
	});
}

export const fixtureFactory = (pi: ExtensionAPI): void => {
	pi.on("ui_prompt_start", (event) => {
		fixtureUIPromptEvents.push({ type: "start", kind: event.kind });
	});
	pi.on("ui_prompt_end", (event) => {
		fixtureUIPromptEvents.push({ type: "end", kind: event.kind });
	});

	pi.registerCommand("fixture-status", {
		description: "Report the fixture feature status.",
		handler: async () => {},
	});

	pi.registerTool({
		name: "fixture_lookup",
		label: "Fixture lookup",
		description: "Read a path through the approval gate.",
		parameters: Type.Object({ path: Type.String() }),
		approval: "read",
		target: "path",
		execute: async (_toolCallId, params) => text(`lookup ${params.path}`),
	});

	pi.registerTool({
		name: "fixture_session_read",
		label: "Fixture session read",
		description: "Read a typed fixture entry through a hook-derived approval target.",
		parameters: Type.Object({}),
		approval: "read",
		target: "session",
		approvalCacheTargets: () => [{ kind: "session", operation: "read", customType: "fixture.note" }],
		execute: async () => text("session read"),
	});

	pi.registerTool({
		name: "fixture_slow",
		label: "Fixture slow",
		description: "Wait for its signal so a cancelled job can abort it.",
		parameters: Type.Object({}),
		...execTool,
		execute: async (_toolCallId, _params, signal) =>
			new Promise<ReturnType<typeof text>>((resolve) => {
				let settled = false;
				const finish = (reason: "aborted" | "timeout") => {
					if (settled) return;
					settled = true;
					if (reason === "aborted") fixtureNestedAborts.push("aborted");
					resolve(text(reason));
				};
				// Generous fallback: the normal test path aborts immediately; a slow CI must not
				// turn the abort case into a "timeout" race.
				const timer = setTimeout(() => finish("timeout"), 1000);
				signal?.addEventListener(
					"abort",
					() => {
						clearTimeout(timer);
						finish("aborted");
					},
					{ once: true },
				);
			}),
	});

	pi.registerTool({
		name: "fixture_form",
		label: "Fixture form",
		description: "Ask the user for fixture values through the form UI.",
		parameters: Type.Object({}),
		...execTool,
		execute: async (_toolCallId, _params, _signal, _onUpdate, ctx) => {
			const result = await ctx.ui.form({
				title: "Fixture form",
				description: "Values for the end-to-end harness.",
				fields: [
					{ kind: "text", id: "note", label: "Note", required: true },
					{ kind: "text", id: "secret", label: "Secret", secret: true },
					{ kind: "number", id: "count", label: "Count", integer: true, min: 0 },
					{
						kind: "select",
						id: "choice",
						label: "Choice",
						options: [
							{ value: "a", label: "A" },
							{ value: "b", label: "B" },
						],
						defaultValue: "a",
					},
					{ kind: "confirm", id: "confirm", label: "Confirm", defaultValue: true },
				],
			});
			if (result.status !== "submitted") return text(`form:${result.status}`);
			const note = result.values.note;
			const entryId = ctx.session.append(fixtureNoteEntry, { text: typeof note === "string" ? note : "" });
			return {
				content: [{ type: "text" as const, text: `form:submitted entry:${entryId} timedOut:${result.timedOut}` }],
				details: { entryId, timedOut: result.timedOut },
			};
		},
	});

	pi.registerTool({
		name: "fixture_record",
		label: "Fixture record",
		description: "Append a typed fixture entry.",
		parameters: Type.Object({ text: Type.String() }),
		...execTool,
		execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
			const entryId = ctx.session.append(fixtureNoteEntry, { text: params.text });
			return {
				content: [{ type: "text", text: `recorded ${entryId}` }],
				details: { entryId },
			};
		},
	});

	pi.registerTool({
		name: "fixture_setting",
		label: "Fixture setting",
		description: "Read the fixture feature settings.",
		parameters: Type.Object({}),
		...execTool,
		execute: async () => text(JSON.stringify(pi.getFeatureSettings(fixtureSettings))),
	});

	pi.registerTool({
		name: "fixture_job_start",
		label: "Fixture job start",
		description: "Start a fixture job.",
		parameters: Type.Object({
			delayMs: Type.Optional(Type.Number({ minimum: 0 })),
			nested: Type.Optional(Type.Boolean()),
		}),
		...execTool,
		execute: async (toolCallId, params, _signal, _onUpdate, ctx) => {
			const handle = ctx.jobs.start({
				kind: "fixture.work",
				label: "fixture job",
				parentToolCallId: toolCallId,
				run: async (runContext) => {
					if (params.nested) {
						const outcome = await runContext.executeTool("fixture_slow", {});
						return text(outcome.isError ? "nested error" : "nested done");
					}
					return runFixtureJob(runContext, params.delayMs ?? 10);
				},
			});
			return {
				content: [{ type: "text", text: `started ${handle.id}` }],
				details: { id: handle.id },
			};
		},
	});

	pi.registerTool({
		name: "fixture_job_wait",
		label: "Fixture job wait",
		description: "Wait for a fixture job.",
		parameters: Type.Object({ id: Type.String(), timeoutMs: Type.Optional(Type.Number({ minimum: 0 })) }),
		...execTool,
		execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
			const handle = ctx.jobs.get(params.id);
			if (!handle) return text("missing job");
			const outcome = await handle.wait(
				params.timeoutMs === undefined ? undefined : { timeoutMs: params.timeoutMs },
			);
			if (outcome.status === "completed") {
				const message = outcome.result.content
					.filter((block): block is { type: "text"; text: string } => block.type === "text")
					.map((block) => block.text)
					.join("\n");
				return text(message || "completed");
			}
			return text(`status:${outcome.status}`);
		},
	});

	pi.registerTool({
		name: "fixture_job_cancel",
		label: "Fixture job cancel",
		description: "Cancel a fixture job.",
		parameters: Type.Object({ id: Type.String() }),
		...execTool,
		execute: async (_toolCallId, params, _signal, _onUpdate, ctx) => {
			const cancelled = await ctx.jobs.cancel(params.id, "fixture cancel");
			const status = ctx.jobs.get(params.id)?.status() ?? "missing";
			return text(`cancelled:${cancelled} status:${status}`);
		},
	});

	pi.registerTool({
		name: "fixture_job_liveness",
		label: "Fixture job liveness",
		description: "Read job liveness.",
		parameters: Type.Object({}),
		...execTool,
		execute: async (_toolCallId, _params, _signal, _onUpdate, ctx) => text(JSON.stringify(ctx.jobs.getLiveness())),
	});
};

export const fixtureFeature: FeatureModule = {
	id: "fixture",
	factory: fixtureFactory,
};

export const fixtureManifest: FeatureManifest = {
	schemaVersion: 1,
	feature: "fixture",
	title: "Fixture feature",
	status: "active",
	origin: "native",
	nativeRationale: "Test fixture for the feature harness; no upstream reference applies.",
	registration: { replaceable: false, hidden: false },
	references: [],
	tests: [
		"packages/coding-agent/test/suite/feature-harness.test.ts",
		"packages/coding-agent/test/suite/jobs-harness.test.ts",
	],
	settings: ["features.fixture.enabled", "features.fixture.limit"],
	sessionEntries: ["fixture.note"],
	tools: [
		{ name: "fixture_lookup", approval: "read", target: "path" },
		{ name: "fixture_session_read", approval: "read", target: "session", targetDerivation: "hook" },
		{ name: "fixture_form", approval: "exec", target: "none" },
		{ name: "fixture_slow", approval: "exec", target: "none" },
		{ name: "fixture_record", approval: "exec", target: "none" },
		{ name: "fixture_setting", approval: "exec", target: "none" },
		{ name: "fixture_job_start", approval: "exec", target: "none" },
		{ name: "fixture_job_wait", approval: "exec", target: "none" },
		{ name: "fixture_job_cancel", approval: "exec", target: "none" },
		{ name: "fixture_job_liveness", approval: "exec", target: "none" },
	],
	commands: ["fixture-status"],
	jobs: ["fixture.work"],
};
