/**
 * Activity lane rendering.
 *
 * The lane is a domain-free string renderer: the view-model supplies `ActivityFacts`, the host
 * supplies a `ShellTheme`/`ShellStrings`, and this module decides the rows. It returns 0-2 rows
 * (a primary activity row plus an optional queue row) and never exceeds `width` columns.
 *
 * Width degradation follows the UX spec: notices drop first, then tokens, elapsed, and speed, then
 * the queue, then the hint falls back to its first token, and finally the primary row is truncated.
 * Spinner frames and labels are data; no glyph or copy is hardcoded here.
 */

import { truncateToWidth, visibleWidth } from "../../utils.ts";
import type { ActivityFacts } from "../facts.ts";
import type { ShellTheme } from "../theme/contract.ts";
import type { ShellStrings } from "../theme/strings.ts";
import { DEFAULT_SHELL_STRINGS } from "../theme/strings.ts";

type HintForm = "full" | "first" | "none";

function formatTokens(tokens: number): string {
	const value = Math.max(0, tokens);
	if (value < 1_000) return `${Math.round(value)}`;
	if (value < 10_000) return `${(value / 1_000).toFixed(1)}k`;
	if (value < 1_000_000) return `${Math.round(value / 1_000)}k`;
	if (value < 10_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
	return `${Math.round(value / 1_000_000)}M`;
}

function spinnerFor(theme: ShellTheme, frame: number): string {
	const frames = theme.symbols.spinner;
	if (frames.length === 0) return "";
	return frames[Math.floor(Math.abs(frame)) % frames.length]!;
}

function firstToken(text: string): string {
	const match = /^\S+/.exec(text.trim());
	return match ? match[0] : "";
}

export function renderActivityLane(
	facts: ActivityFacts,
	theme: ShellTheme,
	width: number,
	frame: number,
	now: number,
	strings: ShellStrings = DEFAULT_SHELL_STRINGS,
): string[] {
	const maxWidth = Math.max(0, Math.floor(width));
	if (maxWidth === 0) return [];

	const notices = (facts.notices ?? []).filter((notice) => notice.length > 0);
	const queuedCount = Math.floor(facts.queued ?? 0);
	const queued = queuedCount > 0 ? queuedCount : undefined;

	if (facts.kind === "idle") {
		if (notices.length === 0 && queued === undefined) return [];

		const queueText =
			queued === undefined ? undefined : theme.fg("text", `${theme.symbols.queue} ${strings.queued(queued)}`);
		const noticesText = notices.length === 0 ? undefined : theme.fg("dim", notices.join(" · "));

		if (queueText !== undefined && noticesText !== undefined) {
			const gap = maxWidth - visibleWidth(queueText) - visibleWidth(noticesText);
			if (gap >= 0) return [`${queueText}${" ".repeat(gap)}${noticesText}`];
			// Notices yield first; then the queue yields if it still cannot fit.
			return visibleWidth(queueText) <= maxWidth ? [queueText] : [];
		}
		if (queueText !== undefined) return visibleWidth(queueText) <= maxWidth ? [queueText] : [];
		if (noticesText !== undefined) return [truncateToWidth(noticesText, maxWidth, theme.symbols.ellipsis)];
		return [];
	}

	const spinner = spinnerFor(theme, frame);
	const spinnerPrefix = spinner.length > 0 ? `${theme.fg("accent", spinner)} ` : "";

	const retry = facts.retry;
	const retryText =
		facts.kind === "retrying"
			? retry === undefined
				? (facts.label ?? strings.working)
				: strings.retry(retry.attempt, retry.max, Math.ceil(retry.delayMs / 1_000))
			: undefined;
	const labelText =
		facts.kind === "compacting"
			? (facts.label ?? strings.compacting)
			: facts.kind === "working"
				? (facts.label ?? strings.working)
				: (retryText ?? strings.working);

	const elapsed =
		facts.kind !== "working" || facts.startedAt === undefined
			? undefined
			: Math.max(0, Math.floor((now - facts.startedAt) / 1_000));
	const tokens = facts.kind === "working" ? facts.tokens : undefined;
	const speed = facts.kind === "working" ? facts.speed : undefined;
	const reason = facts.kind === "retrying" ? retry?.reason : undefined;

	const keep = {
		notices: notices.length > 0,
		tokens: tokens !== undefined,
		elapsed: elapsed !== undefined,
		speed: speed !== undefined,
	};
	let hintForm: HintForm = facts.interruptHint === undefined ? "none" : "full";

	const buildLeft = (): string => {
		const parts = [spinnerPrefix, theme.fg("text", labelText)];
		const metrics: string[] = [];
		if (keep.elapsed && elapsed !== undefined) metrics.push(`${elapsed}s`);
		if (keep.tokens && tokens !== undefined) metrics.push(`${formatTokens(tokens)} tok`);
		if (keep.speed && speed !== undefined) metrics.push(`${speed} tok/s`);
		if (metrics.length > 0) parts.push(theme.fg("dim", ` ${metrics.join(" · ")}`));
		if (reason) parts.push(theme.fg("dim", ` · ${reason}`));
		return parts.join("");
	};

	const buildRight = (): string => {
		const parts: string[] = [];
		if (keep.notices) parts.push(theme.fg("dim", notices.join(" · ")));
		if (hintForm !== "none" && facts.interruptHint !== undefined) {
			const hint = hintForm === "full" ? facts.interruptHint : firstToken(facts.interruptHint);
			if (hint.length > 0) parts.push(theme.fg("dim", hint));
		}
		return parts.join("  ");
	};

	const fits = (): boolean => {
		const leftWidth = visibleWidth(buildLeft());
		const rightWidth = visibleWidth(buildRight());
		return rightWidth === 0 ? leftWidth <= maxWidth : leftWidth + rightWidth <= maxWidth;
	};

	while (!fits()) {
		if (keep.notices) {
			keep.notices = false;
			continue;
		}
		if (keep.tokens) {
			keep.tokens = false;
			continue;
		}
		if (keep.elapsed) {
			keep.elapsed = false;
			continue;
		}
		if (keep.speed) {
			keep.speed = false;
			continue;
		}
		if (hintForm === "full") {
			hintForm = "first";
			continue;
		}
		if (hintForm === "first") {
			hintForm = "none";
			continue;
		}
		break;
	}

	const left = buildLeft();
	const right = buildRight();
	const leftWidth = visibleWidth(left);
	const rightWidth = visibleWidth(right);

	let primary: string;
	if (rightWidth === 0) {
		primary = leftWidth <= maxWidth ? left.trimEnd() : truncateToWidth(left, maxWidth, theme.symbols.ellipsis);
	} else if (leftWidth + rightWidth > maxWidth) {
		primary = truncateToWidth(left, maxWidth, theme.symbols.ellipsis);
	} else {
		const gap = maxWidth - leftWidth - rightWidth;
		primary = `${left}${" ".repeat(gap)}${right}`;
	}

	if (queued === undefined) return [primary];
	const queueRow = theme.fg("text", `${theme.symbols.queue} ${strings.queued(queued)}`);
	if (visibleWidth(queueRow) > maxWidth) return [primary];
	return [primary, queueRow];
}
