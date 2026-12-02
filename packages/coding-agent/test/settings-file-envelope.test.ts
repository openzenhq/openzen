import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Compile } from "typebox/compile";
import { afterEach, describe, expect, it } from "vitest";
import { renderConfigSchemas } from "../scripts/generate-schemas.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { CURRENT_SETTINGS_VERSION, SettingsSchema } from "../src/core/settings-schema.ts";

const temporaryDirectories: string[] = [];

function createDirectories(): { agentDir: string; projectDir: string } {
	const root = mkdtempSync(join(tmpdir(), "openzen-settings-envelope-"));
	temporaryDirectories.push(root);
	const agentDir = join(root, "agent");
	const projectDir = join(root, "project");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(projectDir, { recursive: true });
	return { agentDir, projectDir };
}

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

describe("settings file envelope", () => {
	it("writes schemaVersion with a save and keeps the runtime settings envelope-free", async () => {
		expect(Number.isInteger(CURRENT_SETTINGS_VERSION)).toBe(true);
		expect(CURRENT_SETTINGS_VERSION).toBeGreaterThanOrEqual(1);
		const { agentDir, projectDir } = createDirectories();
		const manager = SettingsManager.create(projectDir, agentDir);

		manager.setTheme("light");
		await manager.flush();

		const saved = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8")) as Record<string, unknown>;
		expect(saved.schemaVersion).toBe(CURRENT_SETTINGS_VERSION);
		expect(saved.theme).toBe("light");
		expect(manager.getSettings()).not.toHaveProperty("schemaVersion");
		expect(manager.getGlobalSettings()).not.toHaveProperty("schemaVersion");
	});

	it("loads a legacy file without an envelope", () => {
		const { agentDir, projectDir } = createDirectories();
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "dark" }));

		const manager = SettingsManager.create(projectDir, agentDir);

		expect(manager.getTheme()).toBe("dark");
		expect(manager.getSettings()).not.toHaveProperty("schemaVersion");
	});

	it("preserves W3 approval settings through a save", async () => {
		const { agentDir, projectDir } = createDirectories();
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({
				approvalMode: "write",
				tools: { approval: { bash: "deny", read: "allow" } },
			}),
		);

		const manager = SettingsManager.create(projectDir, agentDir);
		expect(manager.getApprovalMode()).toBe("write");
		expect(manager.getApprovalRules()).toEqual({ bash: "deny", read: "allow" });

		manager.setTheme("light");
		await manager.flush();

		const saved = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8")) as Record<string, unknown>;
		expect(saved.schemaVersion).toBe(CURRENT_SETTINGS_VERSION);
		expect(saved.approvalMode).toBe("write");
		expect(saved.tools).toEqual({ approval: { bash: "deny", read: "allow" } });
	});

	it("publishes the envelope in the generated settings schema", () => {
		const schema = JSON.parse(renderConfigSchemas().get("schemas/settings.schema.json") ?? "") as {
			properties: Record<string, unknown>;
		};
		expect(schema.properties.schemaVersion).toMatchObject({
			type: "integer",
			minimum: 1,
			default: CURRENT_SETTINGS_VERSION,
		});

		const validator = Compile(schema);
		expect(validator.Check({ schemaVersion: CURRENT_SETTINGS_VERSION, theme: "dark" })).toBe(true);
		expect(validator.Check({ theme: "dark" })).toBe(true);
		expect(validator.Check({ schemaVersion: 0 })).toBe(false);
		expect(validator.Check({ schemaVersion: "1" })).toBe(false);
	});

	it("keeps the runtime schema free of the envelope field", () => {
		expect((SettingsSchema as { properties: Record<string, unknown> }).properties).not.toHaveProperty(
			"schemaVersion",
		);
	});
});
