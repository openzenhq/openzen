import { setKeybindings } from "@openzenhq/pi-tui";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { ApprovalSelectorComponent } from "../src/modes/interactive/components/approval-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe("ApprovalSelectorComponent", () => {
	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new KeybindingsManager());
	});

	it("shows the effective mode, source and project override path", () => {
		const selector = new ApprovalSelectorComponent({
			state: { mode: "write", source: "project" },
			projectSettingsPath: "C:\\repo\\.openzen\\settings.json",
			onSelect: () => {},
			onCancel: () => {},
		});

		const output = stripAnsi(selector.render(100).join("\n"));

		expect(output).toContain("Current: write (project)");
		expect(output).toContain("Project settings");
		expect(output).toContain("C:\\repo\\.openzen\\settings.json");
		expect(output).toContain("always-ask");
		expect(output).toContain("write");
		expect(output).toContain("yolo");
		expect(output).toContain("Cancel");
	});

	it("explains that a session mode is process-only and unsaved", () => {
		const selector = new ApprovalSelectorComponent({
			state: { mode: "write", source: "session" },
			onSelect: () => {},
			onCancel: () => {},
		});

		const output = stripAnsi(selector.render(100).join("\n")).replace(/\s+/g, " ");

		expect(output).toContain("Current: write (session)");
		expect(output).toContain("process only");
		expect(output).toContain("not saved");
	});

	it("warns before selection when global settings cannot save", () => {
		const selector = new ApprovalSelectorComponent({
			state: { mode: "write", source: "global" },
			saveBlockedReason: "Settings file /tmp/settings.json is read-only",
			onSelect: () => {},
			onCancel: () => {},
		});

		const output = stripAnsi(selector.render(100).join("\n")).replace(/\s+/g, " ");

		expect(output).toContain("Settings file /tmp/settings.json is read-only");
		expect(output).toContain("applies to this process only");
	});

	it("explains that a CLI override controls the running process", () => {
		const selector = new ApprovalSelectorComponent({
			state: { mode: "always-ask", source: "cli" },
			onSelect: () => {},
			onCancel: () => {},
		});

		const output = stripAnsi(selector.render(100).join("\n")).replace(/\s+/g, " ");

		expect(output).toContain("Current: always-ask (CLI)");
		expect(output).toContain("--approval-mode");
		expect(output).toContain("does not change this process");
	});

	it("selects always-ask and write without a second confirmation", () => {
		const onSelect = vi.fn();
		const selector = new ApprovalSelectorComponent({
			state: { mode: "write", source: "global" },
			onSelect,
			onCancel: () => {},
		});

		selector.handleInput("\x1b[A");
		selector.handleInput("\r");
		expect(onSelect).toHaveBeenLastCalledWith("always-ask");

		const writeSelector = new ApprovalSelectorComponent({
			state: { mode: "always-ask", source: "global" },
			onSelect,
			onCancel: () => {},
		});
		writeSelector.handleInput("\x1b[B");
		writeSelector.handleInput("\r");
		expect(onSelect).toHaveBeenLastCalledWith("write");
	});

	it("requires a second confirmation before enabling yolo", () => {
		const onSelect = vi.fn();
		const selector = new ApprovalSelectorComponent({
			state: { mode: "always-ask", source: "global" },
			onSelect,
			onCancel: () => {},
		});

		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b[B");
		selector.handleInput("\r");
		expect(onSelect).not.toHaveBeenCalled();
		const confirmation = stripAnsi(selector.render(100).join("\n"));
		expect(confirmation).toContain("Enable yolo mode?");
		expect(confirmation).toContain("without approval prompts");

		selector.handleInput("\x1b[A");
		selector.handleInput("\r");
		expect(onSelect).toHaveBeenCalledWith("yolo");
	});

	it("lets escape return from the yolo confirmation to the mode list", () => {
		const onSelect = vi.fn();
		const onCancel = vi.fn();
		const selector = new ApprovalSelectorComponent({
			state: { mode: "always-ask", source: "global" },
			onSelect,
			onCancel,
		});

		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b[B");
		selector.handleInput("\r");
		expect(stripAnsi(selector.render(100).join("\n"))).toContain("Enable yolo mode?");

		selector.handleInput("\x1b");
		expect(stripAnsi(selector.render(100).join("\n"))).toContain("Current: always-ask (global)");
		expect(onSelect).not.toHaveBeenCalled();
		expect(onCancel).not.toHaveBeenCalled();
	});

	it("cancels from the mode list", () => {
		const onCancel = vi.fn();
		const selector = new ApprovalSelectorComponent({
			state: { mode: "always-ask", source: "default" },
			onSelect: () => {},
			onCancel,
		});

		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b[B");
		selector.handleInput("\x1b[B");
		selector.handleInput("\r");

		expect(onCancel).toHaveBeenCalledOnce();
	});
});
