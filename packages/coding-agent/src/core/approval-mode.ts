/**
 * The approval mode vocabulary shared by settings, the resolver, the CLI and the TUI.
 *
 * One list defines the runtime type, the settings schema and every selector. A value read from
 * settings or a command line is checked once at that boundary with `isApprovalMode`.
 */

export const APPROVAL_MODES = ["always-ask", "write", "yolo"] as const;

export type ApprovalMode = (typeof APPROVAL_MODES)[number];

/** Which layer supplied the effective mode. A CLI or session override is not a saved settings value. */
export type ApprovalModeSource = "default" | "global" | "project" | "session" | "cli";

export interface ApprovalModeState {
	mode: ApprovalMode;
	source: ApprovalModeSource;
}

export const APPROVAL_MODE_SOURCE_LABELS: Record<ApprovalModeSource, string> = {
	default: "default",
	global: "global",
	project: "project",
	session: "session",
	cli: "CLI",
};

export function isApprovalMode(value: unknown): value is ApprovalMode {
	return typeof value === "string" && APPROVAL_MODES.some((mode) => mode === value);
}

/** Human-readable choices for errors and help: "always-ask, write, or yolo". */
export function formatApprovalModeChoices(): string {
	const last = APPROVAL_MODES[APPROVAL_MODES.length - 1];
	return `${APPROVAL_MODES.slice(0, -1).join(", ")}, or ${last}`;
}

export function formatApprovalModeState(state: ApprovalModeState): string {
	return `${state.mode} (${APPROVAL_MODE_SOURCE_LABELS[state.source]})`;
}
