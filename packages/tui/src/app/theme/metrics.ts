export interface ShellMetrics {
	gaugeCells: number;
	gaugeCellsWide: number;
	hangingIndent: number;
	contextWarningPercent: number;
	contextErrorPercent: number;
	/** Maximum composer height as a ratio of available height; scrolls internally beyond this. */
	composerMaxHeightRatio: number;
	/** Activity spinner frame interval; default 80ms. */
	spinnerIntervalMs: number;
}

export const DEFAULT_SHELL_METRICS: ShellMetrics = {
	gaugeCells: 5,
	gaugeCellsWide: 8,
	hangingIndent: 3,
	contextWarningPercent: 70,
	contextErrorPercent: 90,
	composerMaxHeightRatio: 0.3,
	spinnerIntervalMs: 80,
};
