import { describe, expect, it, vi } from "vitest";
import type { AgentSession } from "../../src/core/agent-session.ts";
import type { ExtensionRunner } from "../../src/core/extensions/runner.ts";
import type { KeybindingsConfig } from "../../src/core/keybindings.ts";
import type { SettingsManager } from "../../src/core/settings-manager.ts";
import { InteractiveMode } from "../../src/modes/interactive/interactive-mode.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

interface ShortcutSetupContext {
	keybindings: { getEffectiveConfig(): KeybindingsConfig };
	sessionManager: { getCwd(): string };
	runtimeHost: { services: { agentDir: string } };
	settingsManager: SettingsManager;
	session: AgentSession;
	createExtensionUIContext: () => never;
	defaultEditor: { onExtensionShortcut?: (data: string) => boolean };
	showError: (message: string) => void;
}

describe("extension shortcut UI events", () => {
	it("uses the runner UI context so shortcut dialogs emit ui_prompt_start/end", async () => {
		const observed: Array<{ type: "start" | "end"; kind: string }> = [];
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("ui_prompt_start", (event) => {
						observed.push({ type: "start", kind: event.kind });
					});
					pi.on("ui_prompt_end", (event) => {
						observed.push({ type: "end", kind: event.kind });
					});
					pi.registerShortcut("ctrl+x", {
						description: "Pick a value",
						handler: async (ctx) => {
							await ctx.ui.select("Pick", ["a"]);
						},
					});
				},
			],
		});
		try {
			await harness.session.bindExtensions({
				uiContext: createTestUiContext({ select: async () => "a" }),
				mode: "tui",
			});

			let rawContextCalls = 0;
			const context: ShortcutSetupContext = {
				keybindings: { getEffectiveConfig: () => ({}) },
				sessionManager: { getCwd: () => harness.tempDir },
				runtimeHost: { services: { agentDir: harness.tempDir } },
				settingsManager: harness.settingsManager,
				session: harness.session,
				createExtensionUIContext: () => {
					rawContextCalls++;
					throw new Error("shortcut used the raw UI context");
				},
				defaultEditor: {},
				showError: (message) => {
					throw new Error(message);
				},
			};
			const prototype = InteractiveMode.prototype as unknown as {
				setupExtensionShortcuts(this: ShortcutSetupContext, runner: ExtensionRunner): void;
			};
			prototype.setupExtensionShortcuts.call(context, harness.session.extensionRunner);

			const handler = context.defaultEditor.onExtensionShortcut;
			if (!handler) throw new Error("shortcut handler was not installed");
			expect(handler("\x18")).toBe(true);

			await vi.waitFor(() => {
				expect(observed).toEqual([
					{ type: "start", kind: "select" },
					{ type: "end", kind: "select" },
				]);
			});
			expect(rawContextCalls).toBe(0);
		} finally {
			harness.cleanup();
		}
	});
});
