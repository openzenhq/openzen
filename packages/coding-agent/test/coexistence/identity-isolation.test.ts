import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ENV_AGENT_DIR,
	ENV_CONFIG_DIR,
	getAgentDir,
	getAuthPath,
	getConfigDir,
	getPackageDir,
	getSettingsPath,
	getShareViewerUrl,
	SITE_URL,
} from "../../src/config.ts";
import { AuthStorage } from "../../src/core/auth-storage.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";

let tempRoot: string;
let piHome: string;
let openzenBase: string;
let openzenAgent: string;
let cwd: string;

beforeEach(() => {
	tempRoot = mkdtempSync(join(tmpdir(), "openzen-coexistence-"));
	piHome = join(tempRoot, "home-with-pi");
	const piAgent = join(piHome, ".pi", "agent");
	mkdirSync(join(piAgent, "sessions"), { recursive: true });
	writeFileSync(join(piAgent, "settings.json"), JSON.stringify({ theme: "light", defaultProjectTrust: "always" }));
	writeFileSync(join(piAgent, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "pi-key" } }));

	openzenBase = join(tempRoot, "openzen-config");
	openzenAgent = join(openzenBase, "agent");
	mkdirSync(join(openzenAgent, "sessions"), { recursive: true });
	writeFileSync(join(openzenAgent, "settings.json"), JSON.stringify({ theme: "dark" }));
	writeFileSync(join(openzenAgent, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "openzen-key" } }));

	cwd = join(tempRoot, "project");
	mkdirSync(cwd, { recursive: true });

	vi.stubEnv(ENV_CONFIG_DIR, openzenBase);
	vi.stubEnv(ENV_AGENT_DIR, "");
	vi.stubEnv("PI_CODING_AGENT_DIR", piAgent);
	vi.stubEnv("PI_PROFILE", "pi-profile");
	vi.stubEnv("PI_PACKAGE_DIR", join(piAgent, "package"));
	vi.stubEnv("PI_SHARE_VIEWER_URL", "https://pi.example/session/");
});

afterEach(() => {
	rmSync(tempRoot, { recursive: true, force: true });
});

describe("pi and OpenZen coexistence", () => {
	it("resolves config paths from OPENZEN_* and ignores the pi variables", () => {
		expect(getConfigDir()).toBe(openzenBase);
		expect(getAgentDir()).toBe(openzenAgent);
		expect(getSettingsPath()).toBe(join(openzenAgent, "settings.json"));
		expect(getAuthPath()).toBe(join(openzenAgent, "auth.json"));
		expect(getAgentDir().startsWith(piHome)).toBe(false);
	});

	it("loads OpenZen settings instead of conflicting pi settings", () => {
		const settings = SettingsManager.create(cwd, getAgentDir());

		expect(settings.getTheme()).toBe("dark");
	});

	it("loads OpenZen auth instead of conflicting pi auth", async () => {
		const auth = AuthStorage.create();

		const providers = (await auth.list()).map((credential) => credential.providerId);
		expect(providers).toEqual(["openai"]);
		expect(await auth.read("openai")).toMatchObject({ type: "api_key", key: "openzen-key" });
		expect(await auth.read("anthropic")).toBeUndefined();
	});

	it("creates sessions under the OpenZen agent directory", () => {
		const manager = SessionManager.create(cwd);
		const sessionDir = manager.getSessionDir();

		expect(sessionDir.startsWith(join(openzenAgent, "sessions"))).toBe(true);
		expect(sessionDir.startsWith(piHome)).toBe(false);
	});

	it("ignores PI_PACKAGE_DIR and PI_SHARE_VIEWER_URL", () => {
		expect(getPackageDir().startsWith(piHome)).toBe(false);
		expect(getShareViewerUrl("gist-1")).toBe(`${SITE_URL}/session/#gist-1`);

		vi.stubEnv("OPENZEN_PACKAGE_DIR", join(tempRoot, "openzen-package"));
		expect(getPackageDir()).toBe(join(tempRoot, "openzen-package"));
	});

	it("writes OpenZen state without touching pi state", async () => {
		const settings = SettingsManager.create(cwd, getAgentDir());
		settings.setTheme("light");
		settings.setDefaultModel("openzen-model");
		await settings.flush();

		const openzenSettings = JSON.parse(readFileSync(getSettingsPath(), "utf8"));
		expect(openzenSettings.theme).toBe("light");
		expect(openzenSettings.defaultModel).toBe("openzen-model");

		const piAgentDir = join(piHome, ".pi", "agent");
		expect(JSON.parse(readFileSync(join(piAgentDir, "settings.json"), "utf8"))).toEqual({
			theme: "light",
			defaultProjectTrust: "always",
		});
		expect(JSON.parse(readFileSync(join(piAgentDir, "auth.json"), "utf8"))).toEqual({
			anthropic: { type: "api_key", key: "pi-key" },
		});
		expect(readdirSync(join(piAgentDir, "sessions"))).toEqual([]);
	});
});
