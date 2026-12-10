/**
 * Status band segment generation.
 *
 * Every glyph comes from `theme.symbols`, so a host can swap in an ASCII theme without the shell
 * knowing. Priorities follow the UX spec drop order: provider, gauge, approval, branch; cwd and
 * model are fixed anchors. Each segment carries the theme ellipsis so ASCII truncation never emits
 * the unicode marker.
 */

import type { StatusFacts, StatusSeg } from "../facts.ts";
import type { ShellTheme } from "../theme/contract.ts";
import type { ShellMetrics } from "../theme/metrics.ts";
import { gauge } from "./gauge.ts";

function branchText(branch: NonNullable<StatusFacts["branch"]>, symbols: ShellTheme["symbols"]): string {
	let text = branch.name;
	if (branch.dirty) text += "*";
	if (branch.ahead) text += `${symbols.moreAbove}${branch.ahead}`;
	if (branch.behind) text += `${symbols.moreBelow}${branch.behind}`;
	return text;
}

export function statusSegs(facts: StatusFacts, theme: ShellTheme, metrics: ShellMetrics, width: number): StatusSeg[] {
	const { symbols } = theme;
	const ellipsis = symbols.ellipsis;
	const segments: StatusSeg[] = [];

	segments.push({
		id: "cwd",
		side: "left",
		priority: 0,
		order: 0,
		text: facts.cwd,
		tone: "text",
		fixed: true,
		elastic: true,
		minWidth: 8,
		shrink: "head",
		ellipsis,
	});

	if (facts.branch) {
		segments.push({
			id: "branch",
			side: "left",
			priority: 4,
			order: 1,
			text: branchText(facts.branch, symbols),
			tone: "accent",
			ellipsis,
		});
	}

	if (facts.approval) {
		segments.push({
			id: "approval",
			side: "left",
			priority: 3,
			order: 2,
			text: `${symbols.approvalDot} ${facts.approval.label}`,
			tone: facts.approval.tone,
			ellipsis,
		});
	}

	if (facts.context) {
		const cells = width >= 100 ? metrics.gaugeCellsWide : metrics.gaugeCells;
		const measured = gauge(facts.context.percent, cells, metrics, theme);
		segments.push({
			id: "gauge",
			side: "left",
			priority: 2,
			order: 3,
			text: measured.text,
			tone: measured.tone,
			ellipsis,
		});
	}

	if (
		facts.provider !== undefined &&
		(facts.showProvider === true || (facts.showProvider === undefined && (facts.providerCount ?? 0) > 1))
	) {
		segments.push({
			id: "provider",
			side: "right",
			priority: 1,
			order: 0,
			text: `(${facts.provider})`,
			tone: "muted",
			ellipsis,
		});
	}

	segments.push({
		id: "model",
		side: "right",
		priority: 0,
		order: 1,
		text: facts.model,
		tone: "text",
		fixed: true,
		shrink: "tail",
		ellipsis,
	});

	if (facts.thinkingSupported !== false && facts.thinking !== undefined && facts.thinking !== "off") {
		segments.push({
			id: "thinking",
			side: "right",
			priority: 2,
			order: 2,
			text: facts.thinking,
			tone: "accent",
			ellipsis,
		});
	}

	if (facts.routedModel) {
		const { id, thinkingLevel } = facts.routedModel;
		const routed = thinkingLevel
			? `${symbols.bullet} ${id} ${symbols.bullet} ${thinkingLevel}`
			: `${symbols.bullet} ${id}`;
		segments.push({
			id: "routedModel",
			side: "right",
			priority: 5,
			order: 3,
			text: routed,
			tone: "muted",
			ellipsis,
		});
	}

	if (facts.experimental) {
		segments.push({
			id: "experimental",
			side: "right",
			priority: 6,
			order: 4,
			text: "xp",
			tone: "warning",
			ellipsis,
		});
	}

	if (facts.extraSegments) {
		for (const extra of facts.extraSegments) {
			segments.push({ ...extra, ellipsis: extra.ellipsis ?? ellipsis });
		}
	}

	return segments;
}
