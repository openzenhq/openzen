/**
 * Status bar segment model.
 *
 * Fitting is a pure width operation: segments degrade to `shortText`, elastic segments shrink to
 * `minWidth`, then the lowest-priority segments are dropped. Only the last remaining segment is
 * truncated. Rendering applies theme colors and is the only theme-bound part of this module.
 *
 * The footer is the first consumer. It keeps byte-identical output with the previous ad-hoc
 * renderer, which is why rows can carry an explicit truncation marker and a minimum side gap.
 */

import { sliceByColumn, truncateToWidth, visibleWidth } from "@openzenhq/pi-tui";
import { theme } from "../../theme/theme.ts";
import type { ThemeColor } from "../../theme/theme-tokens.ts";
import type { DesignTokens } from "../tokens.ts";

export interface StatusSegment {
	id: string;
	side: "left" | "right";
	/** Lower numbers are dropped first. */
	priority: number;
	text: string;
	/** Undefined keeps the text unstyled or preserves styling already present in `text`. */
	tone?: ThemeColor;
	/** Minimum visible width an elastic segment may shrink to before it is dropped. */
	minWidth?: number;
	/** Shown before `text` while the row is over budget. */
	shortText?: string;
	/** How an elastic segment shrinks. `none` makes it droppable instead. */
	shrink?: "head" | "tail" | "none";
	elastic?: boolean;
	/** Truncation marker override, including an empty string. */
	ellipsis?: string;
}

export interface StatusBarRow {
	segments: readonly StatusSegment[];
	/** Color role applied once to each side group after fitting. Used by the footer for parity. */
	tone?: ThemeColor;
	/** Truncation marker; `renderStatusBarRows` defaults this to the token ellipsis. */
	ellipsis?: string;
	/** Minimum visible spaces between the left and right groups. Defaults to one. */
	minGap?: number;
}

/**
 * Fallback marker for direct `fitStatusRow` callers. The renderer always supplies the token
 * ellipsis or a row-level marker, so this only preserves the historical footer default.
 */
const DEFAULT_TRUNCATION_MARKER = "...";

interface SideMetrics {
	leftWidth: number;
	rightWidth: number;
	leftCount: number;
	rightCount: number;
}

function measure(segments: readonly StatusSegment[]): SideMetrics {
	let leftWidth = 0;
	let rightWidth = 0;
	let leftCount = 0;
	let rightCount = 0;
	for (const segment of segments) {
		const width = visibleWidth(segment.text);
		if (segment.side === "right") {
			rightWidth += width;
			rightCount++;
		} else {
			leftWidth += width;
			leftCount++;
		}
	}
	return { leftWidth, rightWidth, leftCount, rightCount };
}

function totalWidth(segments: readonly StatusSegment[], minGap: number): number {
	const { leftWidth, rightWidth, leftCount, rightCount } = measure(segments);
	const gap = leftCount > 0 && rightCount > 0 ? minGap : 0;
	return leftWidth + Math.max(0, leftCount - 1) + rightWidth + Math.max(0, rightCount - 1) + gap;
}

/** Whether `candidate` yields before `current`: lower priority, and on a tie the right side. */
function yieldsFirst(candidate: StatusSegment, current: StatusSegment): boolean {
	if (candidate.priority !== current.priority) return candidate.priority < current.priority;
	if (candidate.side !== current.side) return candidate.side === "right";
	return false;
}

function lowestPriority(segments: readonly StatusSegment[]): StatusSegment | undefined {
	let victim: StatusSegment | undefined;
	for (const segment of segments) {
		if (!victim || yieldsFirst(segment, victim)) victim = segment;
	}
	return victim;
}

/** Keep the tail of a path, dropping whole leading components when possible. */
function elideHead(text: string, maxWidth: number, marker: string): string {
	if (visibleWidth(text) <= maxWidth) return text;
	const markerWidth = visibleWidth(marker);
	if (markerWidth >= maxWidth) return truncateToWidth(marker, maxWidth, "");
	const tailBudget = maxWidth - markerWidth;

	if (!text.includes("\x1b") && text.includes("/")) {
		const parts = text.split("/");
		let tail = parts[parts.length - 1] ?? text;
		for (let index = parts.length - 2; index >= 0; index--) {
			const candidate = `${parts[index]}/${tail}`;
			if (visibleWidth(candidate) > tailBudget) break;
			tail = candidate;
		}
		if (visibleWidth(tail) <= tailBudget) return `${marker}${tail}`;
	}

	const total = visibleWidth(text);
	const tail = sliceByColumn(text, Math.max(0, total - tailBudget), tailBudget);
	// sliceByColumn carries styles into the slice but not their closing sequences.
	const close = text.includes("\x1b") ? "\x1b[0m" : "";
	return `${marker}${tail}${close}`;
}

function shrinkText(segment: StatusSegment, targetWidth: number, marker: string): string {
	if (segment.shrink === "head") return elideHead(segment.text, targetWidth, marker);
	return truncateToWidth(segment.text, targetWidth, marker);
}

/**
 * Fit one row into `width`.
 *
 * Order: `shortText` first (lowest priority first), then the lowest-priority segment is dropped on
 * each step. An elastic segment shrinks toward `minWidth` before it is dropped. When a single
 * segment remains and still overflows, it is truncated with the row/segment marker.
 */
export function fitStatusRow(row: StatusBarRow, width: number): StatusSegment[] {
	const minGap = Math.max(0, row.minGap ?? 1);
	const markerFor = (segment: StatusSegment): string => segment.ellipsis ?? row.ellipsis ?? DEFAULT_TRUNCATION_MARKER;

	let segments = row.segments.filter((segment) => visibleWidth(segment.text) > 0).map((segment) => ({ ...segment }));

	const fits = (): boolean => totalWidth(segments, minGap) <= width;

	// Degrade before dropping.
	while (!fits()) {
		let candidate: StatusSegment | undefined;
		for (const segment of segments) {
			if (segment.shortText === undefined) continue;
			if (visibleWidth(segment.shortText) >= visibleWidth(segment.text)) continue;
			if (!candidate || yieldsFirst(segment, candidate)) candidate = segment;
		}
		if (!candidate) break;
		const shortText = candidate.shortText;
		if (shortText === undefined) break;
		candidate.text = shortText;
		candidate.shortText = undefined;
	}

	// Shrink or drop the lowest-priority segments until the row fits or one segment remains.
	while (!fits() && segments.length > 1) {
		const victim = lowestPriority(segments);
		if (!victim) break;

		const currentWidth = visibleWidth(victim.text);
		const minWidth = Math.max(0, victim.minWidth ?? 0);
		if (victim.elastic && victim.shrink !== "none" && currentWidth > minWidth) {
			const overflow = totalWidth(segments, minGap) - width;
			const targetWidth = Math.max(minWidth, currentWidth - overflow);
			if (targetWidth < currentWidth) {
				const next = shrinkText(victim, targetWidth, markerFor(victim));
				const nextWidth = visibleWidth(next);
				if (nextWidth < currentWidth) {
					victim.text = next;
					// A truncation that leaves only reset bytes still belongs to the row; an empty
					// string means the segment was dropped.
					if (next === "") {
						segments = segments.filter((segment) => segment !== victim);
					}
					continue;
				}
			}
		}

		segments = segments.filter((segment) => segment !== victim);
	}

	// The last segment absorbs the remaining overflow.
	const only = segments.length === 1 ? segments[0] : undefined;
	if (only && !fits()) {
		const before = visibleWidth(only.text);
		only.text = truncateToWidth(only.text, width, markerFor(only));
		if (visibleWidth(only.text) >= before) {
			only.text = truncateToWidth(only.text, width, "");
		}
	}

	return segments;
}

function renderRow(row: StatusBarRow, width: number, tokens: DesignTokens): string {
	const minGap = Math.max(0, row.minGap ?? 1);
	const defaultMarker = row.ellipsis ?? tokens.symbols.ellipsis;
	const hadLeft = row.segments.some((segment) => segment.side === "left");
	const hadRight = row.segments.some((segment) => segment.side === "right");

	// A row tone groups each side into one styled span (footer parity). Otherwise every segment
	// carries its own tone and is styled before fitting, so its truncation marker inherits it.
	const prepared: StatusSegment[] = row.segments
		.filter((segment) => visibleWidth(segment.text) > 0)
		.map((segment) => {
			if (row.tone) {
				return { ...segment, ellipsis: segment.ellipsis ?? defaultMarker };
			}
			if (!segment.tone) {
				return { ...segment, ellipsis: segment.ellipsis ?? defaultMarker };
			}
			return {
				...segment,
				text: theme.fg(segment.tone, segment.text),
				shortText: segment.shortText === undefined ? undefined : theme.fg(segment.tone, segment.shortText),
				ellipsis: segment.ellipsis ?? theme.fg(segment.tone, defaultMarker),
			};
		});

	const fitted = fitStatusRow({ ...row, segments: prepared, ellipsis: defaultMarker, minGap }, width);
	const left = fitted.filter((segment) => segment.side === "left");
	const right = fitted.filter((segment) => segment.side === "right");
	const leftText = left.map((segment) => segment.text).join(" ");
	const rightText = right.map((segment) => segment.text).join(" ");
	const leftWidth = left.reduce((sum, segment) => sum + visibleWidth(segment.text), 0) + Math.max(0, left.length - 1);
	const rightWidth =
		right.reduce((sum, segment) => sum + visibleWidth(segment.text), 0) + Math.max(0, right.length - 1);

	if (row.tone) {
		// Even an emptied side keeps its span so the footer stays byte-identical. When the right
		// side produced no bytes at all, the legacy layout also stops padding the line.
		const leftOut = hadLeft ? theme.fg(row.tone, leftText) : "";
		if (!hadRight) return leftOut;
		const padding =
			rightText === "" ? 0 : hadLeft ? Math.max(0, width - leftWidth - rightWidth) : Math.max(0, width - rightWidth);
		return leftOut + theme.fg(row.tone, `${" ".repeat(padding)}${rightText}`);
	}

	if (!leftText && !rightText) return "";
	if (!leftText) return `${" ".repeat(Math.max(0, width - rightWidth))}${rightText}`;
	const padding = rightText ? Math.max(0, width - leftWidth - rightWidth) : 0;
	return `${leftText}${" ".repeat(padding)}${rightText}`;
}

/** Render one line per row. Lines are not padded beyond the alignment between their two sides. */
export function renderStatusBarRows(rows: readonly StatusBarRow[], width: number, tokens: DesignTokens): string[] {
	return rows.map((row) => renderRow(row, width, tokens));
}
