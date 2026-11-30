import { statSync } from "node:fs";
import { relative } from "node:path";
import { fuzzyFilter } from "@openzenhq/pi-tui";
import type { Skill } from "../../../core/skills.ts";
import type { SourceInfo, SourceOrigin, SourceScope } from "../../../core/source-info.ts";
import { isPathWithin } from "../../../utils/paths.ts";

export type SkillGroupId = "project" | "user" | "temporary";

export const GROUP_ORDER: readonly SkillGroupId[] = ["project", "user", "temporary"];

export const GROUP_LABELS: Record<SkillGroupId, string> = {
	project: "Project",
	user: "User",
	temporary: "Temporary",
};

const GROUP_RANK: Record<SkillGroupId, number> = {
	project: 0,
	user: 1,
	temporary: 2,
};

const ORIGIN_RANK: Record<SourceOrigin, number> = {
	"top-level": 0,
	package: 1,
};

const SCOPE_TAGS: Record<SourceScope, string> = {
	project: "p",
	user: "u",
	temporary: "t",
};

export interface SkillSelectorItem {
	skill: Skill;
	group: SkillGroupId;
	groupLabel: string;
	packageLabel?: string;
	scopeTag: string;
	manual: boolean;
	displayPath: string;
	tokenEstimate?: number;
	searchText: string;
}

export type SkillRow =
	| { kind: "header"; group: SkillGroupId; label: string; count: number }
	| { kind: "item"; item: SkillSelectorItem };

export interface BuildSkillItemsOptions {
	cwd: string;
	home: string;
}

export function getGroupId(scope: SourceScope): SkillGroupId {
	return scope;
}

export function getScopeTag(scope: SourceScope): string {
	return SCOPE_TAGS[scope];
}

/** Package source badge for package skills, e.g. `@acme/skills` or `git:github.com/acme/skills`. */
export function formatPackageLabel(info: SourceInfo): string | undefined {
	if (info.origin !== "package") return undefined;
	return info.source.startsWith("npm:") ? info.source.slice("npm:".length) : info.source;
}

/** Homed/cwd relative display path with forward slashes, falling back to the absolute path. */
export function formatDisplayPath(filePath: string, cwd: string, home: string): string {
	if (isPathWithin(cwd, filePath)) return toForwardSlashes(relative(cwd, filePath));
	if (isPathWithin(home, filePath)) return `~/${toForwardSlashes(relative(home, filePath))}`;
	return toForwardSlashes(filePath);
}

export function estimateSkillTokens(filePath: string): number | undefined {
	try {
		return Math.ceil(statSync(filePath).size / 4);
	} catch {
		return undefined;
	}
}

export function formatTokenCount(tokens: number): string {
	if (tokens < 1000) return String(tokens);
	if (tokens < 10000) return `${(tokens / 1000).toFixed(1).replace(/\.0$/, "")}k`;
	return `${Math.round(tokens / 1000)}k`;
}

function toForwardSlashes(value: string): string {
	return value.split("\\").join("/");
}

/** Normalize loaded skills into display items, ordered by group, then origin, then name. */
export function buildSkillItems(skills: readonly Skill[], options: BuildSkillItemsOptions): SkillSelectorItem[] {
	const items = skills.map((skill): SkillSelectorItem => {
		const group = getGroupId(skill.sourceInfo.scope);
		const packageLabel = formatPackageLabel(skill.sourceInfo);
		const tokenEstimate = estimateSkillTokens(skill.filePath);
		return {
			skill,
			group,
			groupLabel: GROUP_LABELS[group],
			...(packageLabel === undefined ? {} : { packageLabel }),
			scopeTag: getScopeTag(skill.sourceInfo.scope),
			manual: skill.disableModelInvocation,
			displayPath: formatDisplayPath(skill.filePath, options.cwd, options.home),
			...(tokenEstimate === undefined ? {} : { tokenEstimate }),
			searchText: `${skill.name} ${skill.description}`,
		};
	});
	return items.sort((left, right) => {
		const byGroup = GROUP_RANK[left.group] - GROUP_RANK[right.group];
		if (byGroup !== 0) return byGroup;
		const byOrigin = ORIGIN_RANK[left.skill.sourceInfo.origin] - ORIGIN_RANK[right.skill.sourceInfo.origin];
		if (byOrigin !== 0) return byOrigin;
		return left.skill.name.localeCompare(right.skill.name);
	});
}

/**
 * Rows for the current query: grouped headers while browsing, a flat score-ordered list while searching.
 * An empty (or whitespace-only) query browses by group.
 */
export function buildSkillRows(items: readonly SkillSelectorItem[], query: string): SkillRow[] {
	if (query.trim() !== "") {
		return fuzzyFilter([...items], query, (item) => item.searchText).map(
			(item): SkillRow => ({ kind: "item", item }),
		);
	}
	const rows: SkillRow[] = [];
	for (const group of GROUP_ORDER) {
		const groupItems = items.filter((item) => item.group === group);
		if (groupItems.length === 0) continue;
		rows.push({ kind: "header", group, label: GROUP_LABELS[group], count: groupItems.length });
		for (const item of groupItems) rows.push({ kind: "item", item });
	}
	return rows;
}
