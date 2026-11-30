import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@openzenhq/pi-tui";
import { theme } from "../theme/theme.ts";
import { formatTokenCount, type SkillSelectorItem } from "./skill-selector-model.ts";

export interface SkillRowRenderOptions {
	/** Cursor row: the one `Enter` acts on when nothing is checked. */
	highlighted: boolean;
	/** Included in the inserted command list. */
	checked: boolean;
	width: number;
	showDescription: boolean;
	showScopeTag: boolean;
}

const MAX_PACKAGE_LABEL_WIDTH = 14;
const MAX_PREVIEW_DESCRIPTION_LINES = 10;
/** Default preview height: name, path, meta, blank, description, blank, hint. */
const DEFAULT_PREVIEW_LINES = 16;

/**
 * One list row, padded to `width`. The cursor row is marked with `❯` and checked rows with `✓`,
 * so neither state depends on color.
 */
export function renderSkillRow(item: SkillSelectorItem, options: SkillRowRenderOptions): string {
	const cursor = options.highlighted ? theme.fg("accent", "❯ ") : "  ";
	const check = options.checked ? `${theme.fg("success", "✓")} ` : "  ";
	const name = options.highlighted ? theme.fg("accent", item.skill.name) : item.skill.name;
	const badges: string[] = [];
	if (options.showScopeTag) badges.push(theme.fg("dim", `[${item.scopeTag}]`));
	if (item.packageLabel) {
		badges.push(theme.fg("dim", `[${truncateToWidth(item.packageLabel, MAX_PACKAGE_LABEL_WIDTH, "…")}]`));
	}
	if (item.manual) badges.push(theme.fg("warning", "[manual]"));
	const badgeText = badges.length > 0 ? ` ${badges.join(" ")}` : "";
	const heading = `${cursor}${check}${name}${badgeText}`;
	const remaining = Math.max(0, options.width - visibleWidth(heading) - 2);
	const description =
		options.showDescription && remaining > 1
			? `  ${theme.fg("muted", truncateToWidth(item.skill.description, remaining, "…"))}`
			: "";
	return truncateToWidth(`${heading}${description}`, options.width, "…", true);
}

/** Group header, e.g. `PROJECT · 4`. No padding: the caller pads rows to the column width. */
export function renderGroupHeader(label: string, count: number, width: number): string {
	return truncateToWidth(theme.fg("muted", `${label.toUpperCase()} · ${count}`), width, "…");
}

/** Keep the end of a path so the parent directories stay readable: `…/frontend-design/SKILL.md`. */
function fitPathTail(path: string, width: number): string {
	if (visibleWidth(path) <= width) return path;
	const segments = path.split("/");
	for (let index = 1; index < segments.length; index++) {
		const candidate = `…/${segments.slice(index).join("/")}`;
		if (visibleWidth(candidate) <= width) return candidate;
	}
	return "…";
}

/**
 * Preview pane lines for one skill, at most `lineBudget` lines so the caller keeps a fixed body height.
 * The description shrinks to fit the budget, keeping the name, path, and hint lines.
 * Lines are not padded; the caller pads them to the column width and height.
 */
export function renderSkillPreview(
	item: SkillSelectorItem,
	width: number,
	hint: string,
	lineBudget: number = DEFAULT_PREVIEW_LINES,
): string[] {
	const contentWidth = Math.max(1, width - 2);

	const scopeLabel = item.groupLabel.toLowerCase();
	const fullPathText = `${scopeLabel} · ${item.displayPath}`;
	const fittedPathText =
		visibleWidth(fullPathText) <= contentWidth ? fullPathText : fitPathTail(item.displayPath, contentWidth);

	const header = [
		truncateToWidth(
			`${theme.fg("accent", item.skill.name)} ${theme.fg("dim", `[${item.scopeTag}]`)}`,
			contentWidth,
			"…",
		),
		theme.fg("dim", truncateToWidth(fittedPathText, contentWidth, "…")),
	];
	const meta: string[] = [];
	if (item.tokenEstimate !== undefined) meta.push(`~${formatTokenCount(item.tokenEstimate)} tokens`);
	if (item.manual) meta.push("manual");
	if (meta.length > 0) {
		header.push(theme.fg("dim", truncateToWidth(meta.join(" · "), contentWidth, "…")));
	}

	// Header + blank line + description + blank line + hint must fit in lineBudget.
	const descriptionBudget = Math.max(0, Math.min(MAX_PREVIEW_DESCRIPTION_LINES, lineBudget - header.length - 3));
	const wrapped = wrapTextWithAnsi(item.skill.description, contentWidth);
	const visible = wrapped.slice(0, descriptionBudget);
	if (wrapped.length > descriptionBudget && visible.length > 0) {
		const lastIndex = visible.length - 1;
		// Reserve the last column for a single truncation marker; truncating with an ellipsis and
		// appending another one produced "……" when the line itself had to be clipped.
		visible[lastIndex] = `${truncateToWidth(visible[lastIndex] ?? "", Math.max(1, contentWidth - 1), "")}…`;
	}

	return [
		...header,
		"",
		...visible.map((line) => theme.fg("text", truncateToWidth(line, contentWidth, "…"))),
		"",
		theme.fg("dim", truncateToWidth(hint, contentWidth, "…")),
	].slice(0, Math.max(1, lineBudget));
}
