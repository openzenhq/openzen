/**
 * Slot precedence for the agent shell.
 *
 * A custom footer always wins and hides the status band. In portal (legacy) mode the legacy footer
 * takes the footer position; if it is missing, the status band remains so the user never gets an
 * empty status area. A custom header hides the built-in welcome. A custom editor replaces the band
 * composer.
 */

import type { Component } from "../../tui.ts";
import type { ShellSlots } from "../host.ts";

export interface ResolvedShellSlots {
	header?: Component;
	/** Custom footer, or the legacy footer when legacy mode is active. */
	footer?: Component;
	editor?: Component;
	showWelcome: boolean;
	showStatusBand: boolean;
}

export function resolveShellSlots(
	slots: Partial<ShellSlots>,
	statusMode: "band" | "legacy-footer" | undefined,
): ResolvedShellSlots {
	const footer = slots.footer ?? (statusMode === "legacy-footer" ? slots.legacyFooter : undefined);
	return {
		header: slots.header,
		footer,
		editor: slots.editor,
		showWelcome: slots.header === undefined,
		// A missing legacy footer falls back to the band instead of leaving the status area empty.
		showStatusBand: footer === undefined,
	};
}
