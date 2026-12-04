import { fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@openzenhq/pi-ai/compat";
import { describe, expect, it } from "vitest";
import { fixtureNoteEntry } from "../fixtures/feature/entries.ts";
import { fixtureFeature, fixtureManifest, fixtureNestedAborts } from "../fixtures/feature/index.ts";
import { fixtureSettings } from "../fixtures/feature/settings.ts";
import { createFeatureHarness } from "./feature-harness.ts";
import { getMessageText, getToolResult } from "./harness.ts";

function jobIdFromStart(context: TranscriptContext): string {
	const result = context.messages.findLast(
		(message) => message.role === "toolResult" && message.toolName === "fixture_job_start",
	);
	const text = getMessageText(result);
	const id = /started (\S+)/.exec(text)?.[1];
	if (!id) throw new Error(`fixture_job_start did not return an id: ${text}`);
	return id;
}

describe("jobs harness", () => {
	it("starts a feature job and waits for it from a second tool", async () => {
		const harness = await createFeatureHarness({
			feature: fixtureFeature,
			manifest: fixtureManifest,
			settingsDefinitions: [fixtureSettings],
			sessionEntryDefinitions: [fixtureNoteEntry],
		});
		try {
			harness.setResponses([
				fauxAssistantMessage([fauxToolCall("fixture_job_start", { delayMs: 20 })], {
					stopReason: "toolUse",
				}),
				(context) =>
					fauxAssistantMessage(
						[fauxToolCall("fixture_job_wait", { id: jobIdFromStart(context), timeoutMs: 2000 })],
						{ stopReason: "toolUse" },
					),
				fauxAssistantMessage("done"),
			]);

			await harness.session.prompt("start and wait");

			expect(getMessageText(getToolResult(harness, "fixture_job_start"))).toMatch(/^started /);
			const waited = getToolResult(harness, "fixture_job_wait");
			expect(waited.isError).toBe(false);
			expect(getMessageText(waited)).toContain("fixture job done");
			expect(harness.jobEvents.some((event) => event.type === "job_finished" && event.status === "completed")).toBe(
				true,
			);
		} finally {
			harness.cleanup();
		}
	});

	it("propagates job cancellation to a nested tool", async () => {
		fixtureNestedAborts.length = 0;
		const harness = await createFeatureHarness({
			feature: fixtureFeature,
			manifest: fixtureManifest,
			settingsDefinitions: [fixtureSettings],
			sessionEntryDefinitions: [fixtureNoteEntry],
		});
		try {
			harness.setResponses([
				fauxAssistantMessage([fauxToolCall("fixture_job_start", { nested: true })], {
					stopReason: "toolUse",
				}),
				(context) =>
					fauxAssistantMessage([fauxToolCall("fixture_job_cancel", { id: jobIdFromStart(context) })], {
						stopReason: "toolUse",
					}),
				fauxAssistantMessage("done"),
			]);

			await harness.session.prompt("start nested and cancel");

			expect(getMessageText(getToolResult(harness, "fixture_job_cancel"))).toBe("cancelled:true status:cancelled");
			expect(fixtureNestedAborts).toContain("aborted");
		} finally {
			harness.cleanup();
		}
	});

	it("cancels a running feature job from a second tool", async () => {
		const harness = await createFeatureHarness({
			feature: fixtureFeature,
			manifest: fixtureManifest,
			settingsDefinitions: [fixtureSettings],
			sessionEntryDefinitions: [fixtureNoteEntry],
		});
		try {
			harness.setResponses([
				fauxAssistantMessage([fauxToolCall("fixture_job_start", { delayMs: 5000 })], {
					stopReason: "toolUse",
				}),
				(context) =>
					fauxAssistantMessage([fauxToolCall("fixture_job_cancel", { id: jobIdFromStart(context) })], {
						stopReason: "toolUse",
					}),
				fauxAssistantMessage("done"),
			]);

			await harness.session.prompt("start and cancel");

			const cancelled = getToolResult(harness, "fixture_job_cancel");
			expect(cancelled.isError).toBe(false);
			expect(getMessageText(cancelled)).toBe("cancelled:true status:cancelled");
			expect(harness.jobEvents.some((event) => event.type === "job_finished" && event.status === "cancelled")).toBe(
				true,
			);
		} finally {
			harness.cleanup();
		}
	});
});
