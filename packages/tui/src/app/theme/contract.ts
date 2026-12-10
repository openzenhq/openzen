export type ShellColor = "text" | "muted" | "dim" | "accent" | "link" | "success" | "warning" | "error" | "border";

export type ShellTone = ShellColor;

export interface ShellRgb {
	r: number;
	g: number;
	b: number;
}

export interface ShellSymbols {
	separator: string;
	gutter: string;
	gaugeFull: string;
	gaugeEmpty: string;
	spinner: readonly string[];
	queue: string;
	moreAbove: string;
	moreBelow: string;
	approvalDot: string;
	bullet: string;
	ellipsis: string;
	prompt: string;
}

export interface ShellEffects {
	gradient: boolean;
	shimmer: boolean;
	gaugeGradient: boolean;
}

export interface ShellTheme {
	fg(role: ShellColor, text: string): string;
	bg(role: "selectedBg", text: string): string;
	style(text: string, attrs: { bold?: boolean; italic?: boolean; underline?: boolean }): string;
	rgb(role: ShellColor): ShellRgb;
	colorMode: "truecolor" | "256" | "16" | "none";
	symbols: ShellSymbols;
	effects: ShellEffects;
}
