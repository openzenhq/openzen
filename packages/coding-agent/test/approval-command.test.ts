import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setKeybindings } from "@openzenhq/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ApprovalMode, ApprovalModeState } from "../src/core/approval-mode.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import {
	type ApprovalModeSaveResult,
	type SettingsManager,
	SettingsManager as SettingsManagerClass,
} from "../src/core/settings-manager.ts";
import { CURRENT_SETTINGS_VERSION } from "../src/core/settings-schema.ts";
import type { ApprovalSelectorComponent } from "../src/modes/interactive/components/approval-selector.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

interface ApprovalCommandContext {
	settingsManager: SettingsManager;
	footer: { setApprovalMode: (state: unknown) => void; invalidate: () => void };
	ui: { requestRender: () => void };
	showStatus: (message: string) => void;
	showError: (message: string) => void;
	showSelector: (create: (done: () => void) => { component: ApprovalSelectorComponent }) => void;
	applyApprovalMode: (mode: ApprovalMode) => Promise<void>;
	formatApprovalModeChange: (mode: ApprovalMode, state: ApprovalModeState) => string;
	formatApprovalModeSaveFailure: (
		mode: ApprovalMode,
		result: Extract<ApprovalModeSaveResult, { kind: "unsaved" }>,
	) => string;
}

const approvalCommandPrototype = InteractiveMode.prototype as unknown as {
	showApprovalSelector(this: ApprovalCommandContext): void;
	applyApprovalMode(this: ApprovalCommandContext, mode: ApprovalMode): Promise<void>;
	formatApprovalModeChange(this: ApprovalCommandContext, mode: ApprovalMode, state: ApprovalModeState): string;
	formatApprovalModeSaveFailure(
		this: ApprovalCommandContext,
		mode: ApprovalMode,
		result: Extract<ApprovalModeSaveResult, { kind: "unsaved" }>,
	): string;
};

function openSelector(settingsManager: SettingsManager): {
	selector: ApprovalSelectorComponent;
	context: ApprovalCommandContext;
} {
	let selector: ApprovalSelectorComponent | undefined;
	const context = {
		settingsManager,
		footer: { setApprovalMode: vi.fn(), invalidate: vi.fn() },
		ui: { requestRender: vi.fn() },
		showStatus: vi.fn(),
		showError: vi.fn(),
		showSelector: (create: (done: () => void) => { component: ApprovalSelectorComponent }) => {
			selector = create(() => {}).component;
		},
	} as unknown as ApprovalCommandContext;
	context.applyApprovalMode = (mode) => approvalCommandPrototype.applyApprovalMode.call(context, mode);
	context.formatApprovalModeChange = (mode, state) =>
		approvalCommandPrototype.formatApprovalModeChange.call(context, mode, state);
	context.formatApprovalModeSaveFailure = (mode, result) =>
		approvalCommandPrototype.formatApprovalModeSaveFailure.call(context, mode, result);
	approvalCommandPrototype.showApprovalSelector.call(context);
	if (!selector) throw new Error("approval selector was not created");
	return { selector, context };
}

describe("/approval", () => {
	const temporaryDirectories: string[] = [];

	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new KeybindingsManager());
	});

	afterEach(() => {
		for (const directory of temporaryDirectories.splice(0)) {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	function directories(): { root: string; agentDir: string; projectDir: string; projectSettings: string } {
		const root = mkdtempSync(join(tmpdir(), "openzen-approval-command-"));
		temporaryDirectories.push(root);
		const agentDir = join(root, "agent");
		const projectDir = join(root, "project");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(join(projectDir, ".openzen"), { recursive: true });
		return { root, agentDir, projectDir, projectSettings: join(projectDir, ".openzen", "settings.json") };
	}

	it("saves a selected mode globally and applies it immediately", async () => {
		const { agentDir, projectDir } = directories();
		const manager = SettingsManagerClass.create(projectDir, agentDir);
		const { selector, context } = openSelector(manager);

		selector.handleInput("\x1b[B");
		selector.handleInput("\r");
		await vi.waitFor(() => expect(context.showStatus).toHaveBeenCalledWith("Approval mode: write (global)"));

		expect(manager.getApprovalModeState()).toEqual({ mode: "write", source: "global" });
		expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8")).approvalMode).toBe("write");
		expect(context.footer.setApprovalMode).toHaveBeenCalledWith({ mode: "write", source: "global" });
	});

	it("warns when project settings keep overriding the saved global mode", async () => {
		const { agentDir, projectDir, projectSettings } = directories();
		writeFileSync(projectSettings, JSON.stringify({ approvalMode: "yolo" }));
		const manager = SettingsManagerClass.create(projectDir, agentDir, { projectTrusted: true });
		const { selector, context } = openSelector(manager);

		selector.handleInput("\x1b[A");
		selector.handleInput("\x1b[A");
		selector.handleInput("\r");
		await vi.waitFor(() => {
			const message = vi.mocked(context.showStatus).mock.calls.at(-1)?.[0];
			expect(message).toContain(projectSettings);
		});

		expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8")).approvalMode).toBe("always-ask");
		expect(manager.getApprovalModeState()).toEqual({ mode: "yolo", source: "project" });
		const message = vi.mocked(context.showStatus).mock.calls.at(-1)?.[0];
		expect(message).toContain("overrides it with yolo");
		expect(message).toContain("--approval-mode");
	});

	it("warns when a CLI override keeps controlling the process", async () => {
		const { agentDir, projectDir } = directories();
		const manager = SettingsManagerClass.create(projectDir, agentDir);
		manager.setApprovalModeOverride("always-ask");
		const { selector, context } = openSelector(manager);

		selector.handleInput("\x1b[B");
		selector.handleInput("\r");
		await vi.waitFor(() => {
			const message = vi.mocked(context.showStatus).mock.calls.at(-1)?.[0];
			expect(message).toContain("--approval-mode");
		});

		expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8")).approvalMode).toBe("write");
		expect(manager.getApprovalModeState()).toEqual({ mode: "always-ask", source: "cli" });
		const message = vi.mocked(context.showStatus).mock.calls.at(-1)?.[0];
		expect(message).toContain("stays on always-ask");
	});

	it("requires confirmation before saving yolo", async () => {
		const { agentDir, projectDir } = directories();
		const manager = SettingsManagerClass.create(projectDir, agentDir);
		const { selector, context } = openSelector(manager);

		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b[B");
		selector.handleInput("\r");
		expect(manager.getApprovalModeState()).toEqual({ mode: "always-ask", source: "default" });

		selector.handleInput("\x1b[A");
		selector.handleInput("\r");
		await vi.waitFor(() =>
			expect(context.showStatus).toHaveBeenCalledWith(
				"Approval mode: yolo. File writes and commands run without approval prompts.",
			),
		);

		expect(manager.getApprovalModeState()).toEqual({ mode: "yolo", source: "global" });
	});

	it("cancels without writing or changing the effective mode", () => {
		const { agentDir, projectDir } = directories();
		const manager = SettingsManagerClass.create(projectDir, agentDir);
		const { selector, context } = openSelector(manager);

		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b[B");
		selector.handleInput("\r");

		expect(manager.getApprovalModeState()).toEqual({ mode: "always-ask", source: "default" });
		expect(context.footer.setApprovalMode).not.toHaveBeenCalled();
		expect(context.showStatus).not.toHaveBeenCalled();
	});

	it("reports a read-only newer settings file instead of claiming success", async () => {
		const { agentDir, projectDir } = directories();
		const settingsPath = join(agentDir, "settings.json");
		const content = JSON.stringify({ schemaVersion: CURRENT_SETTINGS_VERSION + 1, approvalMode: "write" });
		writeFileSync(settingsPath, content);
		const manager = SettingsManagerClass.create(projectDir, agentDir);
		const { selector, context } = openSelector(manager);

		expect(stripAnsi(selector.render(100).join("\n"))).toContain("read-only");

		selector.handleInput("\x1b[B");
		selector.handleInput("\r");
		selector.handleInput("\x1b[A");
		selector.handleInput("\r");

		await vi.waitFor(() => expect(context.showError).toHaveBeenCalled());
		const message = vi.mocked(context.showError).mock.calls.at(-1)?.[0] ?? "";
		expect(message).toContain("Could not save");
		expect(message).toContain("read-only");
		expect(message).toContain("Effective mode for this process is yolo (session).");
		expect(message).toContain("on-disk approval mode is write");
		expect(message).not.toContain("Saved");
		expect(manager.getApprovalModeState()).toEqual({ mode: "yolo", source: "session" });
		expect(manager.getGlobalSettings().approvalMode).toBe("write");
		expect(readFileSync(settingsPath, "utf-8")).toBe(content);
		expect(context.footer.setApprovalMode).toHaveBeenCalledWith({ mode: "yolo", source: "session" });
		expect(context.showStatus).not.toHaveBeenCalled();
	});

	it("does not format a real conflict result as Saved", async () => {
		const { agentDir, projectDir } = directories();
		const settingsPath = join(agentDir, "settings.json");
		const manager = SettingsManagerClass.create(projectDir, agentDir);
		const { context } = openSelector(manager);

		const pending = manager.setApprovalMode("write");
		writeFileSync(settingsPath, JSON.stringify({ approvalMode: "yolo" }));
		const result = await pending;
		if (result.kind !== "unsaved") throw new Error("expected the conflicting write to be unsaved");
		const message = context.formatApprovalModeSaveFailure("write", result);

		expect(message).toContain("Could not save");
		expect(message).toContain("Effective mode for this process is write (session).");
		expect(message).toContain("on-disk approval mode is yolo");
		expect(message).not.toContain("Saved");
	});
});
