/**
 * Status band rendering and click regions.
 *
 * Fit first, then group the survivors. The location group joins `cwd`/`branch` with two plain
 * spaces; the model group joins `model`/`thinking` with a dim bullet; every other group is joined
 * with the dim ` │ ` separator. Groups are assembled from fitted segments only, so a dropped
 * segment never leaves a dangling separator.
 *
 * `renderStatusBand` is the pure string entry point. `StatusBand` adds the `Component` shell: it
 * caches the row plus the visible column ranges of the clickable segments and routes clicks to
 * `ShellActions`.
 */

import type { Component, TuiMouseEvent, TuiMouseEventResult } from "../../tui.ts";
import { visibleWidth } from "../../utils.ts";
import type { StatusFacts, StatusSeg } from "../facts.ts";
import type { ShellActions } from "../host.ts";
import type { ShellTheme } from "../theme/contract.ts";
import type { ShellMetrics } from "../theme/metrics.ts";
import { fitStatusSegs } from "./fit.ts";
import { statusSegs } from "./segments.ts";

const CLICKABLE_IDS = new Set(["model", "approval", "gauge", "branch"]);
const LEFT_CORE_IDS = new Set(["cwd", "branch", "approval", "gauge"]);
const RIGHT_CORE_IDS = new Set(["provider", "model", "thinking", "routedModel", "experimental"]);

interface SegmentGroup {
	segments: readonly StatusSeg[];
	/** Joins segments inside the group; undefined means the group holds one segment. */
	joiner?: string;
}

interface ClickRegion {
	id: string;
	/** Visible column range [start, end) within the rendered row. */
	start: number;
	end: number;
}

interface BandLayout {
	row: string;
	regions: readonly ClickRegion[];
}

function segmentGroups(fitted: readonly StatusSeg[], theme: ShellTheme): SegmentGroup[] {
	const left = fitted.filter((segment) => segment.side === "left");
	const right = fitted.filter((segment) => segment.side === "right");
	const groups: SegmentGroup[] = [];

	const location = left.filter((segment) => segment.id === "cwd" || segment.id === "branch");
	if (location.length > 0) groups.push({ segments: location, joiner: "  " });

	const approval = left.filter((segment) => segment.id === "approval");
	if (approval.length > 0) groups.push({ segments: approval });

	const contextGauge = left.filter((segment) => segment.id === "gauge");
	if (contextGauge.length > 0) groups.push({ segments: contextGauge });

	for (const segment of left) {
		if (!LEFT_CORE_IDS.has(segment.id)) groups.push({ segments: [segment] });
	}

	const provider = right.filter((segment) => segment.id === "provider");
	if (provider.length > 0) groups.push({ segments: provider });

	const modelGroup = right.filter((segment) => segment.id === "model" || segment.id === "thinking");
	if (modelGroup.length > 0) {
		groups.push({ segments: modelGroup, joiner: theme.fg("dim", ` ${theme.symbols.bullet} `) });
	}

	const routed = right.filter((segment) => segment.id === "routedModel");
	if (routed.length > 0) groups.push({ segments: routed });

	const experimental = right.filter((segment) => segment.id === "experimental");
	if (experimental.length > 0) groups.push({ segments: experimental });

	for (const segment of right) {
		if (!RIGHT_CORE_IDS.has(segment.id)) groups.push({ segments: [segment] });
	}

	return groups;
}

function layoutBand(fitted: readonly StatusSeg[], theme: ShellTheme): BandLayout {
	const separator = theme.fg("dim", ` ${theme.symbols.separator} `);
	const pieces: string[] = [];
	const regions: ClickRegion[] = [];
	let column = 0;
	let hasGroup = false;

	for (const group of segmentGroups(fitted, theme)) {
		const visible = group.segments.filter((segment) => visibleWidth(segment.text) > 0);
		if (visible.length === 0) continue;
		if (hasGroup) {
			pieces.push(separator);
			column += visibleWidth(separator);
		}

		let first = true;
		for (const segment of visible) {
			if (!first && group.joiner !== undefined) {
				pieces.push(group.joiner);
				column += visibleWidth(group.joiner);
			}
			const width = visibleWidth(segment.text);
			if (CLICKABLE_IDS.has(segment.id)) {
				regions.push({ id: segment.id, start: column, end: column + width });
			}
			pieces.push(theme.fg(segment.tone ?? "text", segment.text));
			column += width;
			first = false;
		}
		hasGroup = true;
	}

	const row = pieces.join("").trimEnd();
	const rowWidth = visibleWidth(row);
	const clippedRegions = regions
		.map((region) => ({ ...region, end: Math.min(region.end, rowWidth) }))
		.filter((region) => region.start < region.end);
	return { row, regions: clippedRegions };
}

export function renderStatusBand(facts: StatusFacts, theme: ShellTheme, metrics: ShellMetrics, width: number): string {
	return layoutBand(fitStatusSegs(statusSegs(facts, theme, metrics, width), width), theme).row;
}

export class StatusBand implements Component {
	private facts: StatusFacts;
	private theme: ShellTheme;
	private metrics: ShellMetrics;
	private actions: ShellActions | undefined;
	private cachedWidth: number | undefined;
	private cachedLayout: BandLayout | undefined;

	constructor(facts: StatusFacts, theme: ShellTheme, metrics: ShellMetrics, actions?: ShellActions) {
		this.facts = facts;
		this.theme = theme;
		this.metrics = metrics;
		this.actions = actions;
	}

	setFacts(facts: StatusFacts): void {
		this.facts = facts;
		this.invalidate();
	}

	setTheme(theme: ShellTheme): void {
		this.theme = theme;
		this.invalidate();
	}

	setMetrics(metrics: ShellMetrics): void {
		this.metrics = metrics;
		this.invalidate();
	}

	setActions(actions: ShellActions | undefined): void {
		this.actions = actions;
	}

	invalidate(): void {
		this.cachedWidth = undefined;
		this.cachedLayout = undefined;
	}

	render(width: number): readonly string[] {
		return [this.layoutFor(Math.max(0, Math.floor(width))).row];
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "click" || event.y !== 0) return undefined;
		const actions = this.actions;
		if (!actions) return undefined;

		const layout = this.cachedLayout ?? this.layoutFor(Math.max(0, Math.floor(event.width)));
		const region = layout.regions.find((candidate) => event.x >= candidate.start && event.x < candidate.end);
		if (!region) return undefined;

		let action: (() => void) | undefined;
		switch (region.id) {
			case "model":
				action = actions.openModelPicker;
				break;
			case "approval":
				action = actions.cycleApproval ?? actions.openApproval;
				break;
			case "gauge":
				action = actions.openContextDetails;
				break;
			case "branch":
				action = actions.openBranch;
				break;
		}
		if (!action) return undefined;
		action.call(actions);
		return { handled: true };
	}

	private layoutFor(width: number): BandLayout {
		if (this.cachedLayout && this.cachedWidth === width) return this.cachedLayout;
		const fitted = fitStatusSegs(statusSegs(this.facts, this.theme, this.metrics, width), width);
		this.cachedLayout = layoutBand(fitted, this.theme);
		this.cachedWidth = width;
		return this.cachedLayout;
	}
}
