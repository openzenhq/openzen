import type { Component } from "../tui.ts";
import type { ShellFacts, TranscriptSnapshot } from "./facts.ts";
import type { ShellTheme } from "./theme/contract.ts";
import type { ShellMetrics } from "./theme/metrics.ts";
import type { ShellStrings } from "./theme/strings.ts";

export type ShellMode = "fullscreen" | "regular";
export type ShellZone = "welcome" | "transcript" | "status" | "activity" | "composer" | "all";

export interface ShellSlots {
	/** Custom header; hides the built-in welcome when set. */
	header?: Component;
	/** Custom footer; sits below the composer and hides the status band. */
	footer?: Component;
	/** Custom editor; skips the band wrapper and becomes the focus target. */
	editor?: Component;
	/** Legacy footer; only used when statusMode="legacy-footer", below the composer. */
	legacyFooter?: Component;
}

export interface ShellOptions {
	mode: ShellMode;
	theme: ShellTheme;
	strings: ShellStrings;
	metrics: ShellMetrics;
	density?: "compact" | "comfortable";
	initialExpanded?: boolean;
	slots?: Partial<ShellSlots>;
	/** Legacy affects only the status zone; see 05-contracts §7. */
	statusMode?: "band" | "legacy-footer";
}

export interface ShellActions {
	submit(text: string): void;
	followUp(text: string): void;
	interrupt(): void;
	dequeue(): void;
	cycleApproval?(): void;
	openApproval?(): void;
	openModelPicker?(): void;
	openContextDetails?(): void;
	openBranch?(): void;
	toggleDetails?(): void;
	cycleThinking?(): void;
	/** Fullscreen progressive hydration: request materializing transcript items in [from, to). */
	requestTranscriptRange?(from: number, to: number): void;
}

export interface AgentShellHost {
	facts(): ShellFacts;
	transcript(): TranscriptSnapshot;
	actions: ShellActions;
}

export interface AgentShell {
	mount(): void;
	dispose(): void;
	focusTarget(): Component;
	setSlots(slots: Partial<ShellSlots>): void;
	setOptions(next: Partial<ShellOptions>): void;
	layout(mode: ShellMode): void;
	invalidate(zone?: ShellZone): void;
}
