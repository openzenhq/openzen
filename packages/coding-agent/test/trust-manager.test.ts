import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "../src/core/trust-manager.ts";

/**
 * On Windows `tmpdir()` lives under the real user profile; the ancestor walk would then find the
 * real `~/.agents/skills` after HOME is overridden. Use the Public profile (a sibling of the home)
 * so the test only sees the home it sets.
 */
function createTestRoot(): string {
	const bases =
		process.platform === "win32"
			? [process.env.PUBLIC, join(process.env.SystemDrive ?? "C:", "Users", "Public"), tmpdir()]
			: [tmpdir()];
	for (const base of bases) {
		if (!base) continue;
		try {
			return mkdtempSync(join(base, "trust-test-"));
		} catch {
			// Try the next writable base.
		}
	}
	throw new Error("Could not create a trust test directory outside the real home");
}

describe("ProjectTrustStore", () => {
	let tempDir: string;
	let agentDir: string;
	let cwd: string;

	beforeEach(() => {
		tempDir = createTestRoot();
		agentDir = join(tempDir, "agent");
		cwd = join(tempDir, "project");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(cwd, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("stores decisions and inherits from parent directories", () => {
		const store = new ProjectTrustStore(agentDir);
		const parentDir = join(tempDir, "trusted-parent");
		const childDir = join(parentDir, "project");
		mkdirSync(childDir, { recursive: true });

		expect(store.get(childDir)).toBeNull();
		store.set(parentDir, true);
		expect(store.get(childDir)).toBe(true);
		store.set(childDir, false);
		expect(store.get(childDir)).toBe(false);
		store.set(childDir, null);
		expect(store.get(childDir)).toBe(true);
	});

	it("detects trust-requiring project resources", () => {
		const originalHome = process.env.HOME;
		process.env.HOME = tempDir;
		try {
			mkdirSync(join(tempDir, ".openzen", "agent"), { recursive: true });
			mkdirSync(join(tempDir, ".agents", "skills"), { recursive: true });
			expect(hasTrustRequiringProjectResources(tempDir)).toBe(false);
			expect(hasTrustRequiringProjectResources(cwd)).toBe(false);

			writeFileSync(join(tempDir, ".openzen", "settings.json"), "{}");
			expect(hasTrustRequiringProjectResources(tempDir)).toBe(true);
			rmSync(join(tempDir, ".openzen", "settings.json"), { force: true });

			mkdirSync(join(cwd, ".openzen"), { recursive: true });
			writeFileSync(join(cwd, ".openzen", "settings.json"), "{}");
			expect(hasTrustRequiringProjectResources(cwd)).toBe(true);

			rmSync(join(cwd, ".openzen"), { recursive: true, force: true });
			mkdirSync(join(cwd, ".agents", "skills"), { recursive: true });
			expect(hasTrustRequiringProjectResources(cwd)).toBe(true);
		} finally {
			if (originalHome === undefined) {
				delete process.env.HOME;
			} else {
				process.env.HOME = originalHome;
			}
		}
	});

	// Regression test for https://github.com/earendil-works/pi/issues/10488
	it("ignores the user .agents/skills dir when HOME differs only by case on Windows", () => {
		const originalHome = process.env.HOME;
		const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
		const mixedCaseHome = join(tempDir, "Home");
		const projectDir = join(mixedCaseHome, "project");
		mkdirSync(join(mixedCaseHome, ".agents", "skills"), { recursive: true });
		mkdirSync(projectDir, { recursive: true });
		process.env.HOME = mixedCaseHome.toLowerCase();
		Object.defineProperty(process, "platform", { value: "win32" });
		try {
			expect(hasTrustRequiringProjectResources(projectDir)).toBe(false);
		} finally {
			if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
			if (originalHome === undefined) {
				delete process.env.HOME;
			} else {
				process.env.HOME = originalHome;
			}
		}
	});

	// Creating symlinks on Windows needs a privilege the test host may not grant; POSIX CI covers it.
	it.skipIf(process.platform === "win32")("writes through a symlinked trust file without replacing it", () => {
		const trustPath = join(agentDir, "trust.json");
		const target = join(agentDir, "real-trust.json");
		writeFileSync(target, "{}");
		symlinkSync(target, trustPath);
		const store = new ProjectTrustStore(agentDir);

		store.set(cwd, true);

		expect(lstatSync(trustPath).isSymbolicLink()).toBe(true);
		expect(Object.values(JSON.parse(readFileSync(target, "utf-8")) as Record<string, boolean>)).toEqual([true]);
	});

	// Regression test for https://github.com/earendil-works/pi/issues/10488
	it("matches saved decisions regardless of casing on Windows", () => {
		const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
		const projectDir = join(tempDir, "Project-Mixed");
		mkdirSync(projectDir, { recursive: true });
		const store = new ProjectTrustStore(agentDir);
		store.set(projectDir, true);
		Object.defineProperty(process, "platform", { value: "win32" });
		try {
			expect(store.get(projectDir.toLowerCase())).toBe(true);
			store.set(projectDir.toLowerCase(), false);
			const saved = JSON.parse(readFileSync(join(agentDir, "trust.json"), "utf-8")) as Record<string, boolean>;
			expect(Object.values(saved)).toEqual([false]);
			expect(store.get(projectDir)).toBe(false);
		} finally {
			if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
		}
	});
});
