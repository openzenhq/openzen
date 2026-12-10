/**
 * Shell layout mode. Regular mode flows with the terminal's scrollback and never computes zones;
 * fullscreen reports zones and leaves the concrete row placement to `computeZones`.
 */

import type { ShellMode } from "../host.ts";

export interface FlowShellLayout {
	kind: "flow";
	welcomeTop: undefined;
}

export interface ZonesShellLayout {
	kind: "zones";
	welcomeTop: undefined;
}

export type ShellLayout = FlowShellLayout | ZonesShellLayout;

export function createShellLayout(mode: ShellMode): ShellLayout {
	return mode === "fullscreen" ? { kind: "zones", welcomeTop: undefined } : { kind: "flow", welcomeTop: undefined };
}
