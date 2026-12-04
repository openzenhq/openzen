import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@openzenhq/pi-ai/compat";
import { describe, expect, it } from "vitest";
import { fixtureNoteEntry } from "../fixtures/feature/entries.ts";
import { fixtureFeature, fixtureManifest, fixtureUIPromptEvents } from "../fixtures/feature/index.ts";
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

	it("rejects a hook target declaration without approvalCacheTargets", async () => {
		const manifest = structuredClone(fixtureManifest);
		const lookup = manifest.tools.find((tool) => tool.name === "fixture_lookup");
		if (!lookup) throw new Error("fixture manifest lost fixture_lookup");
		lookup.targetDerivation = "hook";
		const harness = await createFeatureHarness({
			feature: fixtureFeature,
			manifest,
			settingsDefinitions: [fixtureSettings],
			sessionEntryDefinitions: [fixtureNoteEntry],
		});
		try {
			expect(() => harness.assertManifest()).toThrow(/approvalCacheTargets/);
		} finally {
			harness.cleanup();
		}
	});

	it("rejects a session target without a hook derivation", async () => {
		const manifest = structuredClone(fixtureManifest);
		const sessionRead = manifest.tools.find((tool) => tool.name === "fixture_session_read");
		if (!sessionRead) throw new Error("fixture manifest lost fixture_session_read");
		delete sessionRead.targetDerivation;
		const harness = await createFeatureHarness({
			feature: fixtureFeature,
			manifest,
			settingsDefinitions: [fixtureSettings],
			sessionEntryDefinitions: [fixtureNoteEntry],
		});
		try {
			expect(() => harness.assertManifest()).toThrow(/targetDerivation/);
		} finally {
			harness.cleanup();
		}
	});

	it("rejects a job kind outside the feature namespace", async () => {
		const manifest = structuredClone(fixtureManifest);
		manifest.jobs = ["other.work"];
		const harness = await createFeatureHarness({
			feature: fixtureFeature,
			manifest,
			settingsDefinitions: [fixtureSettings],
			sessionEntryDefinitions: [fixtureNoteEntry],
		});
		try {
			expect(() => harness.assertManifest()).toThrow(/other\.work/);
		} finally {
			harness.cleanup();
		}
	});

	it("rejects a manifest command that is not registered", async () => {
		const manifest = structuredClone(fixtureManifest);
		manifest.commands = ["fixture-missing"];
		const harness = await createFeatureHarness({
			feature: fixtureFeature,
			manifest,
			settingsDefinitions: [fixtureSettings],
			sessionEntryDefinitions: [fixtureNoteEntry],
		});
		try {
			expect(() => harness.assertManifest()).toThrow(/fixture-missing is not registered/);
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

	it("scripts a form and keeps secret values out of results, entries, and audit", async () => {
		const harness = await createFeatureHarness({
			feature: fixtureFeature,
			manifest: fixtureManifest,
			approvalMode: "always-ask",
			approvalChoices: ["once", "once", "once", "once"],
			settingsDefinitions: [fixtureSettings],
			sessionEntryDefinitions: [fixtureNoteEntry],
			formResults: [
				{
					status: "submitted",
					values: {
						note: "hello",
						secret: "topsecret",
						count: 2,
						choice: "b",
						confirm: true,
					},
					timedOut: false,
				},
			],
		});
		try {
			harness.assertManifest();
			fixtureUIPromptEvents.length = 0;
			harness.setResponses([
				fauxAssistantMessage(
					[
						fauxToolCall("fixture_form", {}),
						fauxToolCall("fixture_job_start", { delayMs: 1 }),
						fauxToolCall("fixture_setting", {}),
						fauxToolCall("fixture_lookup", { path: "../outside.txt" }),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage("done"),
			]);

			await harness.session.prompt("run the fixture");

			expect(harness.formRequests).toHaveLength(1);
			expect(harness.formRequests[0]?.fields.some((field) => field.kind === "text" && field.secret === true)).toBe(
				true,
			);
			expect(getToolResult(harness, "fixture_form").isError).toBe(false);
			expect(getToolResult(harness, "fixture_job_start").isError).toBe(false);
			expect(harness.jobEvents.some((event) => event.type === "job_started")).toBe(true);
			expect(harness.readEntries(fixtureNoteEntry).entries.map((entry) => entry.data.text)).toContain("hello");
			expect(getMessageText(getToolResult(harness, "fixture_setting"))).toContain("enabled");
			expect(harness.approvalRequests.some((request) => request.toolName === "fixture_lookup")).toBe(true);
			expect(fixtureUIPromptEvents).toContainEqual({ type: "start", kind: "form" });
			expect(fixtureUIPromptEvents).toContainEqual({ type: "end", kind: "form" });

			const serializedMessages = JSON.stringify(harness.session.messages);
			expect(serializedMessages).not.toContain("topsecret");
			const serializedEntries = JSON.stringify(harness.sessionManager.getEntries());
			expect(serializedEntries).not.toContain("topsecret");
			const auditDir = join(harness.tempDir, "audit");
			expect(existsSync(auditDir)).toBe(true);
			for (const file of readdirSync(auditDir)) {
				expect(readFileSync(join(auditDir, file), "utf8")).not.toContain("topsecret");
			}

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
		} finally {
			harness.cleanup();
		}
	});
});
