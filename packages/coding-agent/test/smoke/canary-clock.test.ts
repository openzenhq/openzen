import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@openzenhq/pi-ai";
import { Compile } from "typebox/compile";
import { afterEach, describe, expect, it } from "vitest";
import { renderConfigSchemas } from "../../scripts/generate-schemas.ts";
import { loadExtensions } from "../../src/core/extensions/loader.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { CURRENT_SESSION_VERSION } from "../../src/core/session-versions.ts";
import { CURRENT_SETTINGS_VERSION } from "../../src/core/settings-schema.ts";
import { type Settings, SettingsManager } from "../../src/core/settings-manager.ts";
import { toJsonEvent } from "../../src/modes/json-event.ts";
import { createHarness, getMessageText, getToolResult, type Harness } from "../suite/harness.ts";
import { createTestResourceLoader } from "../utilities.ts";

const FIXED_TIME = "2026-01-01T00:00:00.000Z";
const fixturePath = join(__dirname, "fixtures", "clock-extension.ts");
const harnesses: Harness[] = [];
const temporaryDirectories: string[] = [];

function tempDirectory(): string {
	const directory = mkdtempSync(join(tmpdir(), "openzen-canary-clock-"));
	temporaryDirectories.push(directory);
	return directory;
}

function settingsPath(agentDir: string): string {
	return join(agentDir, "settings.json");
}

function readSettings(path: string): Record<string, unknown> {
	return JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
}

async function clockResourceLoader(directory: string) {
	const loaded = await loadExtensions([fixturePath], directory);
	expect(loaded.errors).toEqual([]);
	// The fixture declares apiVersion 1, so it is not a legacy extension.
	expect(loaded.warnings).toEqual([]);
	return { ...createTestResourceLoader(), getExtensions: () => loaded };
}

afterEach(() => {
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

/**
 * Scope: this canary exercises an existing `custom` entry at the current session version. It
 * deliberately does not introduce a new entry type; the new-entry-type -> version-bump rule is
 * covered by scripts/check-foundation.test.mjs, and v1/v2/v3 migration by
 * session-repair-versions.test.ts. `custom` entries use `customType` and do not bump the version.
 */
describe("clock canary", () => {
	it("walks settings migration, approval policy, a custom session entry and JSON event", async () => {
		const settingsRoot = tempDirectory();
		const agentDir = join(settingsRoot, "agent");
		mkdirSync(agentDir, { recursive: true });
		const path = settingsPath(agentDir);
		writeFileSync(path, JSON.stringify({ clock: { enabled: true } }));

		// 1. Settings migration: a legacy file without an envelope gets the current version and keeps
		// the canary's unknown key, which the runtime then exposes.
		const settingsManager = SettingsManager.create(settingsRoot, agentDir);
		expect(readSettings(path)).toEqual({
			schemaVersion: CURRENT_SETTINGS_VERSION,
			clock: { enabled: true },
		});
		expect(
			settingsManager
				.drainWarnings()
				.map((warning) => warning.message)
				.join("\n"),
		).toContain('"clock"');
		const baseSettings = settingsManager.getSettings();
		expect((baseSettings as Record<string, unknown>).clock).toEqual({ enabled: true });

		// A normal save keeps the unknown canary key.
		settingsManager.setTheme("light");
		await settingsManager.flush();
		expect(readSettings(path)).toMatchObject({
			schemaVersion: CURRENT_SETTINGS_VERSION,
			clock: { enabled: true },
			theme: "light",
		});

		// 2. Policy: an untrusted extension tool is exec, so always-ask without a UI denies it.
		const denyHarness = await createHarness({
			resourceLoader: await clockResourceLoader(tempDirectory()),
			settings: { ...baseSettings, approvalMode: "always-ask" },
			initialActiveToolNames: ["clock"],
		});
		harnesses.push(denyHarness);
		denyHarness.setResponses([
			fauxAssistantMessage([fauxToolCall("clock", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("denied"),
		]);
		await denyHarness.session.prompt("call the clock");
		const denied = getToolResult(denyHarness, "clock");
		expect(denied.isError).toBe(true);
		expect(getMessageText(denied)).toContain("[permission_denied]");
		expect(
			denyHarness.sessionManager
				.getEntries()
				.some((entry) => entry.type === "custom" && entry.customType === "clock_invoked"),
		).toBe(false);

		// 3. Allow the same capability explicitly and persist the session entry.
		const sessionRoot = tempDirectory();
		const sessionManager = SessionManager.create(sessionRoot, join(sessionRoot, "sessions"));
		const allowedSettings: Partial<Settings> = { ...baseSettings, approvalMode: "yolo" };
		const allowHarness = await createHarness({
			resourceLoader: await clockResourceLoader(tempDirectory()),
			settings: allowedSettings,
			initialActiveToolNames: ["clock"],
			sessionManager,
		});
		harnesses.push(allowHarness);
		allowHarness.setResponses([
			fauxAssistantMessage([fauxToolCall("clock", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await allowHarness.session.prompt("call the clock");

		const result = getToolResult(allowHarness, "clock");
		expect(result.isError).toBe(false);
		expect(getMessageText(result)).toBe(`clock canary: ${FIXED_TIME}`);
		const clockEntry = allowHarness.sessionManager
			.getEntries()
			.find((entry) => entry.type === "custom" && entry.customType === "clock_invoked");
		if (!clockEntry || clockEntry.type !== "custom") throw new Error("clock_invoked entry was not appended");
		expect(clockEntry.type).toBe("custom");
		expect(clockEntry.customType).toBe("clock_invoked");
		expect(clockEntry.data).toEqual({ at: FIXED_TIME, enabled: true });

		// 4. Session entry version and persistence: the custom entry is valid at the current header
		// version and lands in the session file.
		const file = allowHarness.sessionManager.getSessionFile();
		if (!file) throw new Error("canary session was not persisted");
		const records = readFileSync(file, "utf-8")
			.split("\n")
			.filter((line) => line.trim().length > 0)
			.map((line) => JSON.parse(line) as Record<string, unknown>);
		expect(records[0]).toMatchObject({ type: "session", version: CURRENT_SESSION_VERSION });
		expect(records.some((record) => record.type === "custom" && record.customType === "clock_invoked")).toBe(true);

		// 5. CLI event contract: tool and entry events validate against the versioned JSON schema.
		const clockEvents = allowHarness.events.filter(
			(event) =>
				(event.type === "tool_execution_start" || event.type === "tool_execution_end") &&
				event.toolName === "clock",
		);
		const appended = allowHarness.events.find(
			(event) =>
				event.type === "entry_appended" &&
				event.entry.type === "custom" &&
				event.entry.customType === "clock_invoked",
		);
		if (!appended) throw new Error("canary entry_appended event was not emitted");
		const schemaText = renderConfigSchemas().get("schemas/json-events-v1.schema.json");
		if (!schemaText) throw new Error("json-events-v1.schema.json is missing");
		const validator = Compile(JSON.parse(schemaText));
		expect(clockEvents).toHaveLength(2);
		for (const event of [...clockEvents, appended]) {
			const wire = JSON.parse(JSON.stringify(toJsonEvent(event))) as unknown;
			expect(validator.Check(wire)).toBe(true);
		}
	});
});
