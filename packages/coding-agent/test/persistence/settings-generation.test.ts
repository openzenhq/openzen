import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type SettingsError, SettingsManager } from "../../src/core/settings-manager.ts";

describe("settings generation baseline after a save", () => {
	let root: string;
	let agentDir: string;
	let projectDir: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "openzen-settings-generation-"));
		agentDir = join(root, "agent");
		projectDir = join(root, "project");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(join(projectDir, ".openzen"), { recursive: true });
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	function settingsPath(): string {
		return join(agentDir, "settings.json");
	}

	function readTheme(): unknown {
		return JSON.parse(readFileSync(settingsPath(), "utf8")).theme;
	}

	it("accepts a second save of the same field after the first one landed", async () => {
		writeFileSync(settingsPath(), JSON.stringify({ theme: "dark" }));
		const manager = SettingsManager.create(projectDir, agentDir);

		manager.setTheme("light");
		await manager.flush();
		manager.setTheme("dark");
		await manager.flush();

		// The on-disk value was written by this session, so it is not an external conflict.
		expect(readTheme()).toBe("dark");
		expect(manager.drainErrors()).toEqual([]);
	});

	it("accepts a second queued save of the same field before the first is flushed", async () => {
		writeFileSync(settingsPath(), JSON.stringify({ theme: "dark" }));
		const manager = SettingsManager.create(projectDir, agentDir);

		manager.setTheme("light");
		manager.setTheme("dark");
		await manager.flush();

		expect(readTheme()).toBe("dark");
		expect(manager.drainErrors()).toEqual([]);
	});

	it("accepts a second save of the same nested key", async () => {
		writeFileSync(settingsPath(), JSON.stringify({ modelThinkingLevels: { "p/m": "low" } }));
		const manager = SettingsManager.create(projectDir, agentDir);

		manager.setModelThinkingLevel("p", "m", "medium");
		await manager.flush();
		manager.setModelThinkingLevel("p", "m", "high");
		await manager.flush();

		expect(JSON.parse(readFileSync(settingsPath(), "utf8")).modelThinkingLevels).toEqual({ "p/m": "high" });
		expect(manager.drainErrors()).toEqual([]);
	});

	it("still keeps the on-disk value for a real external change", async () => {
		writeFileSync(settingsPath(), JSON.stringify({ theme: "dark" }));
		const manager = SettingsManager.create(projectDir, agentDir);
		const notified: SettingsError[] = [];
		manager.setErrorHandler((error) => notified.push(error));

		// Another process changes the field this session is about to change.
		writeFileSync(settingsPath(), JSON.stringify({ theme: "external" }));
		manager.setTheme("light");
		await manager.flush();

		expect(readTheme()).toBe("external");
		const errors = manager.drainErrors();
		expect(errors).toHaveLength(1);
		expect(errors[0].error.message).toContain('Settings field "theme" changed on disk');
		// The host is notified at save time, not only when it later drains the queue.
		expect(notified).toHaveLength(1);
		expect(notified[0]?.error.message).toContain('Settings field "theme" changed on disk');
	});

	it("writes the project layer again after a successful project save", async () => {
		const projectSettingsPath = join(projectDir, ".openzen", "settings.json");
		writeFileSync(projectSettingsPath, JSON.stringify({ packages: ["npm:one"] }));
		const manager = SettingsManager.create(projectDir, agentDir);

		manager.setProjectPackages(["npm:two"]);
		await manager.flush();
		manager.setProjectPackages(["npm:three"]);
		await manager.flush();

		expect(JSON.parse(readFileSync(projectSettingsPath, "utf8")).packages).toEqual(["npm:three"]);
		expect(manager.drainErrors()).toEqual([]);
	});

	it("creates the file and updates the baseline when it did not exist at load", async () => {
		expect(existsSync(settingsPath())).toBe(false);
		const manager = SettingsManager.create(projectDir, agentDir);

		manager.setTheme("light");
		await manager.flush();
		manager.setTheme("dark");
		await manager.flush();

		expect(readTheme()).toBe("dark");
		expect(manager.drainErrors()).toEqual([]);
	});
});
