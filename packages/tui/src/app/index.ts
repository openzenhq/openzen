/**
 * Public entry for the domain-free agent shell.
 *
 * `@openzenhq/pi-tui/app` exports `createAgentShell`, the fact/host contracts it consumes, and the
 * theme/string/metric defaults. It depends only on `packages/tui/src` and Node built-ins.
 */

export type {
	ActivityFacts,
	ActivityKind,
	BranchFacts,
	ComposerFacts,
	ShellFacts,
	StatusFacts,
	StatusSeg,
	TranscriptItem,
	TranscriptSnapshot,
	WelcomeFacts,
} from "./facts.ts";
export type {
	AgentShell,
	AgentShellHost,
	ShellActions,
	ShellMode,
	ShellOptions,
	ShellSlots,
	ShellZone,
} from "./host.ts";
export { createAgentShell } from "./shell/shell.ts";
export type { ShellColor, ShellEffects, ShellRgb, ShellSymbols, ShellTheme, ShellTone } from "./theme/contract.ts";
export { DEFAULT_SHELL_THEME } from "./theme/default.ts";
export type { ShellMetrics } from "./theme/metrics.ts";
export { DEFAULT_SHELL_METRICS } from "./theme/metrics.ts";
export type { ShellStrings } from "./theme/strings.ts";
export { DEFAULT_SHELL_STRINGS } from "./theme/strings.ts";
