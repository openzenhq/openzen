/**
 * Composer band: the Editor wrapped in the `╰─ ` gutter and hanging indent.
 *
 * The Editor owns text, cursor, wrapping, and the inline autocomplete menu. This wrapper only
 * prefixes rows: menu rows and continuation text rows get `ShellMetrics.hangingIndent` spaces,
 * while the first text row gets the mode-colored gutter. The menu is placed above so the composer
 * grows upward and the transcript yields instead of being covered.
 */

import type { AutocompleteProvider } from "../../autocomplete.ts";
import { Editor } from "../../components/editor.ts";
import type { Component, TUI, TuiMouseEvent, TuiMouseEventResult } from "../../tui.ts";
import { truncateToWidth, visibleWidth } from "../../utils.ts";
import type { ComposerFacts } from "../facts.ts";
import type { ShellTheme } from "../theme/contract.ts";
import type { ShellMetrics } from "../theme/metrics.ts";
import type { ShellStrings } from "../theme/strings.ts";
import { createComposerEditorTheme } from "./autocomplete.ts";

export interface BandComposerOptions {
	facts?: ComposerFacts;
	autocompleteProvider?: AutocompleteProvider;
}

export class BandComposer implements Component {
	readonly editor: Editor;
	private theme: ShellTheme;
	private strings: ShellStrings;
	private metrics: ShellMetrics;
	private facts: ComposerFacts;

	constructor(
		tui: TUI,
		theme: ShellTheme,
		strings: ShellStrings,
		metrics: ShellMetrics,
		options: BandComposerOptions = {},
	) {
		this.theme = theme;
		this.strings = strings;
		this.metrics = metrics;
		this.facts = options.facts ?? { mode: "normal" };
		this.editor = new Editor(tui, createComposerEditorTheme(theme), {
			borders: "none",
			autocompletePlacement: "above",
			maxHeightRatio: metrics.composerMaxHeightRatio,
			autocompleteMaxVisible: this.facts.maxVisibleAutocomplete,
		});
		if (options.autocompleteProvider) this.editor.setAutocompleteProvider(options.autocompleteProvider);
		this.updatePlaceholder();
	}

	setFacts(facts: ComposerFacts): void {
		this.facts = facts;
		if (facts.maxVisibleAutocomplete !== undefined) {
			this.editor.setAutocompleteMaxVisible(facts.maxVisibleAutocomplete);
		}
		this.updatePlaceholder();
	}

	setTheme(theme: ShellTheme): void {
		this.theme = theme;
		this.editor.setTheme(createComposerEditorTheme(theme));
		this.updatePlaceholder();
	}

	setStrings(strings: ShellStrings): void {
		this.strings = strings;
		this.updatePlaceholder();
	}

	setMetrics(metrics: ShellMetrics): void {
		this.metrics = metrics;
		this.editor.setMaxHeightRatio(metrics.composerMaxHeightRatio);
	}

	setAutocompleteProvider(provider: AutocompleteProvider): void {
		this.editor.setAutocompleteProvider(provider);
	}

	render(width: number): string[] {
		const totalWidth = Math.max(0, Math.floor(width));
		const gutter = this.theme.symbols.gutter;
		const gutterWidth = visibleWidth(gutter);
		const indentWidth = Math.max(gutterWidth, Math.max(0, Math.floor(this.metrics.hangingIndent)));
		const editorWidth = Math.max(0, totalWidth - indentWidth);
		const editorRows = this.editor.render(editorWidth);
		const menuRows = this.editor.renderedAutocompleteHeight;
		const hangingIndent = " ".repeat(indentWidth);
		const modeColor = this.facts.mode === "bash" ? "success" : "accent";
		const gutterText = this.theme.fg(modeColor, gutter) + " ".repeat(indentWidth - gutterWidth);

		return editorRows.map((row, index) => {
			const prefix = index === menuRows ? gutterText : hangingIndent;
			return truncateToWidth(`${prefix}${row}`, totalWidth, "");
		});
	}

	handleInput(data: string): void {
		this.editor.handleInput(data);
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const indentWidth = Math.max(
			visibleWidth(this.theme.symbols.gutter),
			Math.max(0, Math.floor(this.metrics.hangingIndent)),
		);
		if (event.x < indentWidth) return undefined;
		return this.editor.handleMouse({
			...event,
			x: event.x - indentWidth,
			width: Math.max(0, event.width - indentWidth),
		});
	}

	invalidate(): void {
		this.editor.invalidate();
	}

	private updatePlaceholder(): void {
		const text =
			this.facts.placeholder ??
			(this.facts.mode === "bash" ? this.strings.bashPlaceholder : this.strings.placeholder);
		this.editor.setPlaceholder(this.theme.fg("dim", this.theme.style(text, { italic: true })));
	}
}
