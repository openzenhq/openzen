/** How many of each loaded resource kind the startup summary counts. */
export interface LoadedResourceCounts {
	context: number;
	skills: number;
	prompts: number;
	extensions: number;
}

/**
 * One line for the startup header: the non-zero resource counts, with singular labels for one.
 * Returns undefined when nothing loaded, so the caller can omit the line entirely.
 */
export function formatLoadedResourceSummary(counts: LoadedResourceCounts): string | undefined {
	const entries: ReadonlyArray<readonly [number, string, string]> = [
		[counts.context, "context file", "context files"],
		[counts.skills, "skill", "skills"],
		[counts.prompts, "prompt", "prompts"],
		[counts.extensions, "extension", "extensions"],
	];
	const parts = entries
		.filter(([count]) => count > 0)
		.map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
	return parts.length > 0 ? `Loaded ${parts.join(" · ")}` : undefined;
}
