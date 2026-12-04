import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@openzenhq/pi-ai/compat";
import { describe, expect, it } from "vitest";
import { fixtureNoteEntry } from "../fixtures/feature/entries.ts";
import { fixtureFeature, fixtureManifest } from "../fixtures/feature/index.ts";
import { fixtureSettings } from "../fixtures/feature/settings.ts";
import { createFeatureHarness } from "./feature-harness.ts";
import { getMessageText, getToolResult } from "./harness.ts";

describe("feature harness", () => {
	it("loads builtin:<id>, asserts the manifest, and uses entries, jobs, and settings", async () => {
		const harness = await createFeatureHarness({
			feature: fixtureFeature,
			manifest: fixtureManifest,
			settingsDefinitions: [fixtureSettings],
			sessionEntryDefinitions: [fixtureNoteEntry],
		});
		try {
			expect(harness.session.extensionRunner.getExtensionPaths()).toContain("builtin:fixture");
			harness.assertManifest();

			const entryId = harness.session.extensionSession.append(fixtureNoteEntry, { text: "hello" });
			expect(entryId).toBeTruthy();
			expect(harness.readEntries(fixtureNoteEntry).entries.map((entry) => entry.data.text)).toEqual(["hello"]);

			const handle = harness.session.jobRegistry.start({
				kind: "fixture.work",
				label: "harness job",
				run: (ctx) => {
					ctx.reportProgress({ message: "half" });
					return new Promise<never>((_resolve, reject) => {
						ctx.signal.addEventListener("abort", () => reject(new Error("aborted")), {
							once: true,
						});
					});
				},
			});
			await Promise.resolve();
			expect(await handle.cancel("stop")).toBe(true);
			expect(handle.status()).toBe("cancelled");
			expect(harness.jobEvents.some((event) => event.type === "job_started")).toBe(true);
			expect(harness.jobEvents.some((event) => event.type === "job_finished" && event.status === "cancelled")).toBe(
				true,
			);

			expect(harness.settingsManager.getFeatureSettings(fixtureSettings)).toMatchObject({
				enabled: true,
				limit: 3,
			});
		} finally {
			harness.cleanup();
		}
	});

	it("uses the injected feature trust for a builtin:<id> read tool", async () => {
		const harness = await createFeatureHarness({
			feature: fixtureFeature,
			manifest: fixtureManifest,
			approvalMode: "write",
			settingsDefinitions: [fixtureSettings],
			sessionEntryDefinitions: [fixtureNoteEntry],
		});
		try {
			writeFileSync(join(harness.tempDir, "inside.txt"), "inside");
			harness.setResponses([
				fauxAssistantMessage([fauxToolCall("fixture_lookup", { path: "inside.txt" })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);

			await harness.session.prompt("look up");

			const result = getToolResult(harness, "fixture_lookup");
			expect(result.isError).toBe(false);
			expect(getMessageText(result)).toContain("lookup");
			expect(harness.approvalRequests).toEqual([]);
		} finally {
			harness.cleanup();
		}
	});

	it("consumes scripted approval answers", async () => {
		const harness = await createFeatureHarness({
			feature: fixtureFeature,
			manifest: fixtureManifest,
			approvalMode: "always-ask",
			approvalChoices: ["once"],
			settingsDefinitions: [fixtureSettings],
			sessionEntryDefinitions: [fixtureNoteEntry],
		});
		try {
			harness.setResponses([
				fauxAssistantMessage([fauxToolCall("fixture_lookup", { path: "../outside.txt" })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);

			await harness.session.prompt("look up");

			expect(harness.approvalRequests).toHaveLength(1);
			expect(harness.approvalRequests[0]).toMatchObject({
				toolName: "fixture_lookup",
				policyKey: "feature:fixture/fixture_lookup",
			});
			expect(getToolResult(harness, "fixture_lookup").isError).toBe(false);
		} finally {
			harness.cleanup();
		}
	});
});
