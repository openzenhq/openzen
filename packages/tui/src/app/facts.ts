import type { Component } from "../tui.ts";
import type { ShellTone } from "./theme/contract.ts";

export interface StatusSeg {
	id: string;
	side: "left" | "right";
	/** Lower numbers are dropped first. */
	priority: number;
	/** Explicit order within the same priority; the middle yields first, not array order. */
	order: number;
	text: string;
	tone?: ShellTone;
	minWidth?: number;
	shrink?: "head" | "tail" | "none";
	/** Never dropped; only truncated when width is insufficient. */
	fixed?: boolean;
	/** Degrade to this text before dropping. */
	shortText?: string;
	/** Shrink to minWidth before dropping. */
	elastic?: boolean;
	/** Truncation marker; defaults to "…". */
	ellipsis?: string;
}

export interface BranchFacts {
	name: string;
	dirty?: boolean;
	ahead?: number;
	behind?: number;
	/** Git status is loading or failed; true means keep the previous value. */
	stale?: boolean;
}

export interface StatusFacts {
	cwd: string;
	branch?: BranchFacts;
	approval?: {
		label: string;
		tone: ShellTone;
		/** Optional; shown only in the details layer, not the status band. */
		source?: string;
	};
	context?: {
		/** null means unknown (just compacted); the shell shows `?`, not 0. */
		percent: number | null;
		window: number;
		autoCompact?: boolean;
	};
	provider?: string;
	/** Number of available providers; determines whether the provider is shown. */
	providerCount?: number;
	/** Explicit override: true shows, false hides; unset falls back to providerCount > 1. */
	showProvider?: boolean;
	model: string;
	thinking?: string;
	/** Omit the thinking segment when the model does not support thinking. */
	thinkingSupported?: boolean;
	/** Virtual model routing; the details layer must show it, the band may use a low-priority segment. */
	routedModel?: { id: string; thinkingLevel?: string };
	/** Experimental feature marker; shown in details, optional in the status band. */
	experimental?: boolean;
	/** Host-added segments; the shell merges by side/priority/order. */
	extraSegments?: readonly StatusSeg[];
	/** Shown only in the details layer. */
	sessionName?: string;
}

export type ActivityKind = "idle" | "working" | "compacting" | "retrying";

export interface ActivityFacts {
	kind: ActivityKind;
	label?: string;
	startedAt?: number;
	tokens?: number;
	speed?: number;
	retry?: { attempt: number; max: number; delayMs: number; reason?: string };
	interruptHint?: string;
	queued?: number;
	notices?: readonly string[];
}

export interface WelcomeFacts {
	version: string;
	/** Text fallback; the host supplies the app name, the shell does not import `APP_NAME`. */
	name: string;
	mark: readonly string[];
	wordmark: readonly string[];
	tip?: string;
	hints: string;
	expandedHints?: string;
	/** Only rendered in the details layer; the shell does not render a resources row. */
	resources?: string;
	intro?: boolean;
}

export interface ComposerFacts {
	mode: "normal" | "bash" | "thinking";
	thinkingLevel?: string;
	/** Overrides the ShellStrings default placeholder. */
	placeholder?: string;
	disabled?: boolean;
	maxVisibleAutocomplete?: number;
}

export interface ShellFacts {
	status: StatusFacts;
	activity?: ActivityFacts;
	welcome?: WelcomeFacts;
	composer: ComposerFacts;
}

export interface TranscriptItem {
	key: string;
	/** Absolute index in the whole transcript; preserved after hydration. */
	index: number;
	kind: "user" | "assistant" | "tool" | "notice" | "custom";
	component: Component;
}

export interface TranscriptSnapshot {
	/** Materialized items, sorted by index. */
	items: readonly TranscriptItem[];
	/** Total number of items in the whole transcript. */
	total: number;
	/** Materialized absolute range [from, to). */
	hydrated: { from: number; to: number };
}
