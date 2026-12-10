/**
 * Context-window gauge cells.
 *
 * The gauge is a width consumer, so it is computed before fitting: `statusSegs` picks 5 or 8 cells
 * from `ShellMetrics` by terminal width. Tone thresholds also live in `ShellMetrics`; facts only
 * carry the percentage. `null` means "unknown" and renders `?`, never 0.
 */

import type { ShellTheme, ShellTone } from "../theme/contract.ts";
import type { ShellMetrics } from "../theme/metrics.ts";

export function gauge(
	percent: number | null,
	cells: number,
	metrics: ShellMetrics,
	theme: ShellTheme,
): { text: string; tone: ShellTone } {
	const cellCount = Math.max(1, Math.floor(cells));
	if (percent === null) return { text: "?", tone: "dim" };

	const clamped = Math.min(100, Math.max(0, percent));
	const filled = Math.round((clamped / 100) * cellCount);
	const text = `${theme.symbols.gaugeFull.repeat(filled)}${theme.symbols.gaugeEmpty.repeat(cellCount - filled)} ${Math.round(clamped)}%`;
	const tone: ShellTone =
		clamped >= metrics.contextErrorPercent
			? "error"
			: clamped >= metrics.contextWarningPercent
				? "warning"
				: "accent";
	return { text, tone };
}
