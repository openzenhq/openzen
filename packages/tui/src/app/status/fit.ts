/**
 * Status segment fitting.
 *
 * Pure and domain-free: this module knows widths, priorities, and order only. It never imports a
 * theme; rendering applies tones after fitting.
 *
 * Width model: a row costs its segment widths plus one separator budget between adjacent visible
 * segments. Three cells is the widest status-group separator (` │ ` and ` · `), so the budget is
 * conservative for the two-space location group.
 *
 * Degrade before dropping (`shortText`), shrink an elastic segment toward `minWidth` before
 * dropping it, then drop the lowest-priority segment. Fixed segments are never dropped; once only
 * fixed segments remain, they are truncated toward `minWidth` and then further to fit.
 */

import { sliceByColumn, truncateToWidth, visibleWidth } from "../../utils.ts";
import type { StatusSeg } from "../facts.ts";

/** Widest status-group separator reserved between adjacent segments. */
const GAP = 3;
const DEFAULT_ELLIPSIS = "…";

function markerFor(segment: StatusSeg): string {
	return segment.ellipsis ?? DEFAULT_ELLIPSIS;
}

/**
 * Total width including one gap budget between visible segments. A segment that shrank to zero
 * cells (for example a reset-only result) occupies no gap.
 */
function totalWidth(segments: readonly StatusSeg[]): number {
	let width = 0;
	let count = 0;
	for (const segment of segments) {
		const segmentWidth = visibleWidth(segment.text);
		if (segmentWidth === 0) continue;
		width += segmentWidth;
		count++;
	}
	return count > 0 ? width + (count - 1) * GAP : 0;
}

/** Whether `candidate` yields before `current`: lower priority, right side, then nearer the middle. */
function yieldsFirst(candidate: StatusSeg, candidateIndex: number, current: StatusSeg, currentIndex: number): boolean {
	if (candidate.priority !== current.priority) return candidate.priority < current.priority;
	if (candidate.side !== current.side) return candidate.side === "right";
	if (candidate.order !== current.order) {
		return candidate.side === "left" ? candidate.order > current.order : candidate.order < current.order;
	}
	return candidateIndex > currentIndex;
}

function lowestPriorityIndex(
	segments: readonly StatusSeg[],
	include: (segment: StatusSeg) => boolean,
): number | undefined {
	let victim: number | undefined;
	for (let index = 0; index < segments.length; index++) {
		const candidate = segments[index];
		if (!include(candidate)) continue;
		if (victim === undefined || yieldsFirst(candidate, index, segments[victim], victim)) victim = index;
	}
	return victim;
}

/** Indices from the segment that yields first to the one that yields last. */
function yieldOrder(segments: readonly StatusSeg[]): number[] {
	return segments
		.map((_, index) => index)
		.sort((a, b) => {
			const first = segments[a];
			const second = segments[b];
			if (yieldsFirst(first, a, second, b)) return -1;
			if (yieldsFirst(second, b, first, a)) return 1;
			return 0;
		});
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

function shrinkText(segment: StatusSeg, targetWidth: number, marker: string): string {
	if (segment.shrink === "head") return elideHead(segment.text, targetWidth, marker);
	return truncateToWidth(segment.text, targetWidth, marker);
}

/**
 * Truncate fixed segments. The segment that yields last is the anchor kept longest, so it is
 * truncated last. First each segment shrinks toward `minWidth` using its `shrink`; if the row still
 * overflows, everything shrinks further (below `minWidth` when unavoidable).
 */
function truncateFixed(segments: StatusSeg[], width: number): void {
	const fits = (): boolean => totalWidth(segments) <= width;
	const order = yieldOrder(segments).reverse();

	for (const index of order) {
		if (fits()) return;
		const segment = segments[index];
		if (segment.shrink !== "head" && segment.shrink !== "tail") continue;
		const currentWidth = visibleWidth(segment.text);
		const minWidth = Math.max(0, Math.floor(segment.minWidth ?? 0));
		if (currentWidth <= minWidth) continue;
		const overflow = totalWidth(segments) - width;
		const targetWidth = Math.max(minWidth, currentWidth - overflow);
		if (targetWidth < currentWidth) {
			segment.text = shrinkText(segment, targetWidth, markerFor(segment));
		}
	}

	for (const index of order) {
		if (fits()) return;
		const segment = segments[index];
		const currentWidth = visibleWidth(segment.text);
		if (currentWidth === 0) continue;
		const overflow = totalWidth(segments) - width;
		const targetWidth = Math.max(0, currentWidth - overflow);
		if (targetWidth < currentWidth) {
			segment.text = shrinkText(segment, targetWidth, markerFor(segment));
		}
	}
}

/**
 * Fit status segments into `width` columns.
 *
 * Returns cloned surviving segments in their original input order. The input is never mutated.
 */
export function fitStatusSegs(segs: readonly StatusSeg[], width: number): readonly StatusSeg[] {
	const maxWidth = Math.max(0, Math.floor(width));
	let segments = segs.filter((segment) => visibleWidth(segment.text) > 0).map((segment) => ({ ...segment }));
	if (segments.length === 0) return segments;

	const fits = (): boolean => totalWidth(segments) <= maxWidth;

	// Degrade before dropping.
	while (!fits()) {
		const candidateIndex = lowestPriorityIndex(
			segments,
			(segment) =>
				!segment.fixed &&
				segment.shortText !== undefined &&
				visibleWidth(segment.shortText) < visibleWidth(segment.text),
		);
		if (candidateIndex === undefined) break;
		const candidate = segments[candidateIndex];
		const shortText = candidate.shortText;
		if (shortText === undefined) break;
		candidate.text = shortText;
		candidate.shortText = undefined;
	}

	// Shrink an elastic victim toward minWidth; drop it when it cannot shrink further.
	while (!fits()) {
		if (segments.length === 1) break;
		const victimIndex = lowestPriorityIndex(segments, (segment) => !segment.fixed);
		if (victimIndex === undefined) break;
		const victim = segments[victimIndex];
		const currentWidth = visibleWidth(victim.text);
		const minWidth = Math.max(0, Math.floor(victim.minWidth ?? 0));
		if (victim.elastic && victim.shrink !== "none" && currentWidth > minWidth) {
			const overflow = totalWidth(segments) - maxWidth;
			const targetWidth = Math.max(minWidth, currentWidth - overflow);
			if (targetWidth < currentWidth) {
				const next = shrinkText(victim, targetWidth, markerFor(victim));
				const nextWidth = visibleWidth(next);
				if (nextWidth < currentWidth) {
					victim.text = next;
					if (next === "") {
						segments = segments.filter((_, index) => index !== victimIndex);
					}
					continue;
				}
			}
		}
		segments = segments.filter((_, index) => index !== victimIndex);
	}

	// The last remaining segment is never dropped; it absorbs the overflow by truncation.
	if (!fits() && segments.length === 1 && !segments[0].fixed) {
		const only = segments[0];
		const before = visibleWidth(only.text);
		only.text = truncateToWidth(only.text, maxWidth, markerFor(only));
		if (visibleWidth(only.text) >= before) {
			only.text = truncateToWidth(only.text, maxWidth, "");
		}
		return segments;
	}

	if (!fits()) truncateFixed(segments, maxWidth);
	return segments;
}
