export interface ShellStrings {
	working: string;
	placeholder: string;
	bashPlaceholder: string;
	compacting: string;
	retry(attempt: number, max: number, seconds: number): string;
	queued(count: number): string;
	moreAbove(count: number): string;
	moreBelow(count: number): string;
}

export const DEFAULT_SHELL_STRINGS: ShellStrings = {
	working: "Working…",
	placeholder: "Ask anything…",
	bashPlaceholder: "Run a bash command…",
	compacting: "Compacting context…",
	retry: (attempt, max, seconds) => `Retrying (${attempt}/${max}) in ${seconds}s`,
	queued: (count) => `${count} message${count === 1 ? "" : "s"} queued`,
	moreAbove: (count) => `${count} more`,
	moreBelow: (count) => `${count} more`,
};
