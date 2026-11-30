import {
	type Component,
	Container,
	type Focusable,
	getKeybindings,
	getSelectPageIndex,
	Input,
	Spacer,
	Text,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	truncateToWidth,
} from "@openzenhq/pi-tui";
import { CONFIG_DIR_NAME } from "../../../config.ts";
import type { ResourceDiagnostic } from "../../../core/diagnostics.ts";
import type { Skill } from "../../../core/skills.ts";
import { theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyDisplayText, keyText } from "./keybinding-hints.ts";
import { buildSkillItems, buildSkillRows, type SkillRow, type SkillSelectorItem } from "./skill-selector-model.ts";
import { renderGroupHeader, renderSkillPreview, renderSkillRow } from "./skill-selector-render.ts";

/** Item rows (plus group headers) that fit in the list window. The body shrinks below this for short lists. */
export const MAX_VISIBLE_ROWS = 12;
/** Two-column layout: list on the left, preview on the right. */
export const PREVIEW_MIN_WIDTH = 100;
/** Below this width the list drops row descriptions. */
export const DESCRIPTION_MIN_WIDTH = 60;
/** Rows above the list window: border, spacer, title, spacer, search input, spacer. */
const BODY_TOP_ROW = 6;
/** Minimum body height in two-column mode, so the preview always has room for a few description lines. */
const MIN_PREVIEW_ROWS = 8;

export interface SkillSelectorOptions {
	skills: readonly Skill[];
	diagnostics?: readonly ResourceDiagnostic[];
	cwd: string;
	home: string;
	agentDir: string;
	tui: TUI;
	initialQuery?: string;
	/** Skill names already present in the editor; shown checked when the picker opens. */
	initialChecked?: readonly string[];
	/** Called with the chosen skill names, in list order. The caller fills the editor; nothing is sent. */
	onInsert: (skillNames: readonly string[]) => void;
	onCancel: () => void;
}

interface SkillBodyState {
	items: readonly SkillSelectorItem[];
	rows: readonly SkillRow[];
	highlightedRowIndex: number;
	checked: ReadonlySet<string>;
	query: string;
}

interface SkillBodyOptions {
	previewHint: string;
	cwd: string;
	agentDir: string;
}

function firstItemRowIndex(rows: readonly SkillRow[]): number {
	for (let index = 0; index < rows.length; index++) {
		if (rows[index]?.kind === "item") return index;
	}
	return -1;
}

function countItemsThrough(rows: readonly SkillRow[], lastRowIndex: number): number {
	let count = 0;
	for (let index = 0; index <= lastRowIndex && index < rows.length; index++) {
		if (rows[index]?.kind === "item") count += 1;
	}
	return count;
}

function countItems(rows: readonly SkillRow[]): number {
	return countItemsThrough(rows, rows.length - 1);
}

/** Preview column width for a terminal width, or 0 when the terminal is too narrow for two columns. */
function previewWidthFor(width: number): number {
	if (width < PREVIEW_MIN_WIDTH) return 0;
	return Math.min(42, Math.max(34, Math.floor(width * 0.38)));
}

/** Body of the picker: the scrolled list window, plus the preview column on wide terminals. */
class SkillBody implements Component {
	private state: SkillBodyState = {
		items: [],
		rows: [],
		highlightedRowIndex: -1,
		checked: new Set(),
		query: "",
	};
	private visibleStart = 0;
	private visibleRowCount = 0;
	private readonly options: SkillBodyOptions;

	constructor(options: SkillBodyOptions) {
		this.options = options;
	}

	setState(state: SkillBodyState): void {
		this.state = state;
	}

	/** First rendered row of the last frame, used to map mouse rows back to rows. */
	getVisibleStart(): number {
		return this.visibleStart;
	}

	/** Rows rendered in the last frame; a click below this one is on the scroll counter, not on a row. */
	getVisibleRowCount(): number {
		return this.visibleRowCount;
	}

	invalidate(): void {
		// No cached state.
	}

	render(width: number): string[] {
		if (this.state.items.length === 0) return this.renderEmptyState(width);
		if (this.state.rows.length === 0) return this.renderNoMatchState(width);

		const previewWidth = previewWidthFor(width);
		const leftWidth = previewWidth > 0 ? width - previewWidth - 2 : width;
		const leftLines = this.renderRows(leftWidth);
		if (previewWidth === 0) return leftLines;

		// Fixed height in two-column mode: the preview content must not move the frame while browsing.
		const height = Math.max(leftLines.length, MIN_PREVIEW_ROWS);
		const highlightedRow = this.state.rows[this.state.highlightedRowIndex];
		const previewLines =
			highlightedRow?.kind === "item"
				? renderSkillPreview(highlightedRow.item, previewWidth, this.options.previewHint, height)
				: [];
		const composed: string[] = [];
		for (let index = 0; index < height; index++) {
			const left = truncateToWidth(leftLines[index] ?? "", leftWidth, "…", true);
			const right = truncateToWidth(previewLines[index] ?? "", previewWidth - 2, "…", true);
			composed.push(`${left}  ${theme.fg("borderMuted", "│ ")}${right}`);
		}
		return composed;
	}

	private renderRows(width: number): string[] {
		const { rows, highlightedRowIndex, checked, query } = this.state;
		const start = Math.max(
			0,
			Math.min(highlightedRowIndex - Math.floor(MAX_VISIBLE_ROWS / 2), rows.length - MAX_VISIBLE_ROWS),
		);
		const end = Math.min(start + MAX_VISIBLE_ROWS, rows.length);
		this.visibleStart = start;
		this.visibleRowCount = end - start;

		const lines: string[] = [];
		for (let index = start; index < end; index++) {
			const row = rows[index];
			if (!row) continue;
			if (row.kind === "header") {
				lines.push(truncateToWidth(renderGroupHeader(row.label, row.count, width), width, "…", true));
			} else {
				lines.push(
					renderSkillRow(row.item, {
						highlighted: index === highlightedRowIndex,
						checked: checked.has(row.item.skill.name),
						width,
						showDescription: width >= DESCRIPTION_MIN_WIDTH,
						showScopeTag: query.trim() !== "",
					}),
				);
			}
		}
		if (start > 0 || end < rows.length) {
			// Both numbers describe the current filtered list, matching the title counter.
			const position = countItemsThrough(rows, highlightedRowIndex);
			lines.push(truncateToWidth(theme.fg("muted", `  (${position}/${countItems(rows)})`), width, "…", true));
		}
		return lines;
	}

	private renderEmptyState(width: number): string[] {
		// Guidance paths use forward slashes, like the preview, rather than mixing separators.
		const projectPath = `${this.options.cwd}/${CONFIG_DIR_NAME}/skills/<name>/SKILL.md`.replaceAll("\\", "/");
		const userPath = `${this.options.agentDir}/skills/<name>/SKILL.md`.replaceAll("\\", "/");
		const lines = [
			theme.fg("text", "No skills found."),
			theme.fg("dim", `Project: ${projectPath}`),
			theme.fg("dim", `User:    ${userPath}`),
			theme.fg("muted", "Add one, then run /reload."),
		];
		return lines.map((line) => truncateToWidth(line, width, "…", true));
	}

	private renderNoMatchState(width: number): string[] {
		const lines = [
			theme.fg("text", `No skills match "${this.state.query}".`),
			theme.fg(
				"muted",
				`${keyDisplayText("tui.editor.deleteToLineStart")} to clear · ${keyDisplayText("tui.select.cancel")} to close`,
			),
		];
		return lines.map((line) => truncateToWidth(line, width, "…", true));
	}
}

export class SkillSelectorComponent implements Component, Focusable {
	readonly capturesViewportInput = true;
	private readonly options: SkillSelectorOptions;
	private readonly items: SkillSelectorItem[];
	private readonly layout = new Container();
	private readonly searchInput: Input;
	private readonly titleText: Text;
	private readonly footerText: Text;
	private readonly body: SkillBody;
	private readonly tui: TUI;
	private readonly checkedNames = new Set<string>();
	private rows: SkillRow[] = [];
	private highlightedRowIndex = -1;
	private query = "";
	private closed = false;
	private _focused = false;

	constructor(options: SkillSelectorOptions) {
		this.options = options;
		this.tui = options.tui;
		this.items = buildSkillItems(options.skills, { cwd: options.cwd, home: options.home });
		const availableNames = new Set(this.items.map((item) => item.skill.name));
		for (const name of options.initialChecked ?? []) {
			if (availableNames.has(name)) this.checkedNames.add(name);
		}
		this.body = new SkillBody({
			previewHint: `${keyText("app.skills.toggle")} select · ${keyText("tui.select.confirm")} insert`,
			cwd: options.cwd,
			agentDir: options.agentDir,
		});
		this.searchInput = new Input({ placeholder: "Type to filter skills…" });
		this.searchInput.onSubmit = () => this.insertChecked();
		this.titleText = new Text("", 0, 0);
		this.footerText = new Text("", 0, 0);

		this.layout.addChild(new DynamicBorder());
		this.layout.addChild(new Spacer(1));
		this.layout.addChild(this.titleText);
		this.layout.addChild(new Spacer(1));
		this.layout.addChild(this.searchInput);
		this.layout.addChild(new Spacer(1));
		this.layout.addChild(this.body);
		this.layout.addChild(new Spacer(1));
		this.layout.addChild(this.footerText);
		this.layout.addChild(new DynamicBorder());

		this.setQuery(options.initialQuery ?? "");
	}

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.searchInput.focused = value;
	}

	getSearchInput(): Input {
		return this.searchInput;
	}

	/** Skill under the cursor: what `Enter` inserts when nothing is checked. */
	getHighlightedSkill(): Skill | undefined {
		const row = this.rows[this.highlightedRowIndex];
		return row?.kind === "item" ? row.item.skill : undefined;
	}

	/** Checked skill names, in list order. */
	getCheckedSkillNames(): string[] {
		return this.items.filter((item) => this.checkedNames.has(item.skill.name)).map((item) => item.skill.name);
	}

	render(width: number): readonly string[] {
		this.titleText.setText(this.titleLine(width));
		this.footerText.setText(this.footerLine(width));
		return this.layout.render(width);
	}

	invalidate(): void {
		this.layout.invalidate();
	}

	handleInput(data: string): void {
		const kb = getKeybindings();
		if (kb.matches(data, "app.skills.toggle")) {
			this.toggleHighlighted();
			return;
		}
		if (kb.matches(data, "tui.select.up")) {
			this.moveHighlight(-1);
			return;
		}
		if (kb.matches(data, "tui.select.down")) {
			this.moveHighlight(1);
			return;
		}
		const pageIndex = getSelectPageIndex(kb, data, this.highlightedRowIndex, this.rows.length, MAX_VISIBLE_ROWS);
		if (pageIndex !== undefined) {
			this.moveHighlightTo(pageIndex);
			return;
		}
		if (kb.matches(data, "tui.select.confirm")) {
			this.insertChecked();
			return;
		}
		if (kb.matches(data, "tui.select.cancel")) {
			this.cancel();
			return;
		}
		const previousValue = this.searchInput.getValue();
		this.searchInput.handleInput(data);
		const value = this.searchInput.getValue();
		if (value !== previousValue) this.setQuery(value);
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type === "wheel" && event.wheelDelta) {
			this.moveHighlight(event.wheelDelta < 0 ? -1 : 1);
			return { handled: true };
		}
		if (event.button !== "left" || (event.type !== "press" && event.type !== "click")) return undefined;
		// Clicks on the preview column belong to the preview, not to the list rows beside it.
		const previewWidth = previewWidthFor(event.width);
		const leftWidth = previewWidth > 0 ? event.width - previewWidth - 2 : event.width;
		if (event.x >= leftWidth) return undefined;
		const bodyRow = event.y - BODY_TOP_ROW;
		// Rows after the window are the scroll counter line, which is not a selectable row.
		if (bodyRow < 0 || bodyRow >= this.body.getVisibleRowCount()) return undefined;
		const rowIndex = this.body.getVisibleStart() + bodyRow;
		const row = this.rows[rowIndex];
		if (!row || row.kind !== "item") return undefined;
		this.setHighlightedRow(rowIndex);
		if (event.type === "click") this.toggleHighlighted();
		return { handled: true, focus: event.type === "press" };
	}

	private setQuery(query: string): void {
		this.query = query;
		if (this.searchInput.getValue() !== query) {
			this.searchInput.setValue(query);
			// Prefilled queries must not put the caret before the text: typing after
			// `/skills rev` should extend the query, not prepend to it.
			this.searchInput.setCursor(query.length);
		}
		this.refresh();
	}

	private refresh(): void {
		this.rows = buildSkillRows(this.items, this.query);
		this.highlightedRowIndex = firstItemRowIndex(this.rows);
		this.syncBody();
		this.tui.requestRender();
	}

	private syncBody(): void {
		this.body.setState({
			items: this.items,
			rows: this.rows,
			highlightedRowIndex: this.highlightedRowIndex,
			checked: this.checkedNames,
			query: this.query,
		});
	}

	private setHighlightedRow(index: number): void {
		this.highlightedRowIndex = index;
		this.syncBody();
		this.tui.requestRender();
	}

	private moveHighlight(delta: number): void {
		if (this.rows.length === 0) return;
		let index = this.highlightedRowIndex;
		for (let step = 0; step < this.rows.length; step++) {
			index = (index + delta + this.rows.length) % this.rows.length;
			if (this.rows[index]?.kind === "item") {
				this.setHighlightedRow(index);
				return;
			}
		}
	}

	private moveHighlightTo(index: number): void {
		const target = this.nearestItemRowIndex(index);
		if (target >= 0) this.setHighlightedRow(target);
	}

	private nearestItemRowIndex(index: number): number {
		if (this.rows.length === 0) return -1;
		const bounded = Math.max(0, Math.min(index, this.rows.length - 1));
		for (let candidate = bounded; candidate < this.rows.length; candidate++) {
			if (this.rows[candidate]?.kind === "item") return candidate;
		}
		for (let candidate = bounded; candidate >= 0; candidate--) {
			if (this.rows[candidate]?.kind === "item") return candidate;
		}
		return -1;
	}

	/** Check or uncheck the highlighted skill, then advance for quick multi-select. */
	private toggleHighlighted(): void {
		if (this.closed) return;
		const skill = this.getHighlightedSkill();
		if (!skill) return;
		if (this.checkedNames.has(skill.name)) {
			this.checkedNames.delete(skill.name);
		} else {
			this.checkedNames.add(skill.name);
		}
		// Checking and unchecking both move on, so a run of Tabs walks the list either way.
		for (let step = 1; step < this.rows.length; step++) {
			const next = this.rows[this.highlightedRowIndex + step];
			if (next?.kind === "item") {
				this.highlightedRowIndex += step;
				break;
			}
		}
		this.syncBody();
		this.tui.requestRender();
	}

	/** Insert checked skills, or the highlighted one when nothing is checked. Never sends the prompt. */
	private insertChecked(): void {
		if (this.closed) return;
		const names = this.getCheckedSkillNames();
		const skillNames =
			names.length > 0 ? names : [this.getHighlightedSkill()?.name].filter((name) => name !== undefined);
		if (skillNames.length === 0) return;
		this.closed = true;
		this.options.onInsert(skillNames);
	}

	private cancel(): void {
		if (this.closed) return;
		this.closed = true;
		this.options.onCancel();
	}

	private titleLine(width: number): string {
		const matchCount = this.rows.reduce((count, row) => (row.kind === "item" ? count + 1 : count), 0);
		const total = this.items.length;
		const base =
			this.query.trim() === ""
				? `${total} skill${total === 1 ? "" : "s"}`
				: `${matchCount}/${total} · "${this.query}"`;
		const checked = this.checkedNames.size;
		const label = checked > 0 ? `${base} · ${checked} checked` : base;
		return truncateToWidth(`${theme.fg("accent", "Skills")}  ${theme.fg("muted", label)}`, width, "…");
	}

	private footerLine(width: number): string {
		const hasSelectableRow = this.rows.some((row) => row.kind === "item");
		const parts = hasSelectableRow
			? [
					`${keyDisplayText("tui.select.up")}/${keyDisplayText("tui.select.down")} move`,
					`${keyDisplayText("app.skills.toggle")} select`,
					`${keyDisplayText("tui.select.confirm")} insert`,
					`${keyDisplayText("tui.select.cancel")} close`,
				]
			: // Nothing to move to, check, or insert: only closing applies.
				[`${keyDisplayText("tui.select.cancel")} close`];
		const warningCount = this.options.diagnostics?.length ?? 0;
		if (warningCount > 0) {
			parts.push(theme.fg("warning", `${warningCount} skill warning${warningCount === 1 ? "" : "s"}`));
		}
		return truncateToWidth(theme.fg("dim", `  ${parts.join("   ")}`), width, "…");
	}
}
