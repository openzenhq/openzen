/**
 * Structured multi-field form for extensions.
 *
 * Built on the existing Input, Editor, Text, Container, DynamicBorder, and CountdownTimer
 * primitives. It supports text, number, select, and confirm fields; validation keeps the dialog
 * open, and a timeout either cancels or submits only valid values.
 */

import { Container, Editor, type Focusable, getKeybindings, Input, Spacer, Text, type TUI } from "@openzenhq/pi-tui";
import {
	copyExtensionFormValues,
	createExtensionFormDraft,
	type ExtensionFormDraftValue,
	validateExtensionFormDraft,
} from "../../../core/extensions/form.ts";
import type {
	ExtensionFormField,
	ExtensionFormOption,
	ExtensionFormRequest,
	ExtensionFormValues,
} from "../../../core/extensions/types.ts";
import { getEditorTheme, theme } from "../theme/theme.ts";
import { CountdownTimer } from "./countdown-timer.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";

export interface ExtensionFormComponentOptions {
	tui?: TUI;
	timeout?: number;
	timeoutAction?: "submit" | "cancel";
}

type SelectField = Extract<ExtensionFormField, { kind: "select" }>;

interface FormFieldState {
	readonly field: ExtensionFormField;
	readonly label: Text;
	readonly errorText: Text;
	readonly input: Input | undefined;
	readonly editor: Editor | undefined;
	readonly valueText: Text | undefined;
	readonly optionsContainer: Container | undefined;
	selectIndex: number;
	editorSubmitted: boolean;
	pendingEditorText: string | undefined;
}

function firstEnabledIndex(options: readonly ExtensionFormOption[], from: number, direction: 1 | -1): number {
	const count = options.length;
	for (let step = 0; step < count; step++) {
		const index = (((from + direction * step) % count) + count) % count;
		if (options[index]?.disabled !== true) return index;
	}
	return from;
}

export class ExtensionFormComponent extends Container implements Focusable {
	private readonly request: ExtensionFormRequest;
	private readonly onSubmitCallback: (values: ExtensionFormValues, timedOut: boolean) => void;
	private readonly onCancelCallback: (reason: "user" | "timeout") => void;
	private readonly tui: TUI | undefined;
	private readonly timeout: number | undefined;
	private readonly timeoutAction: "submit" | "cancel";
	private readonly draft: Record<string, ExtensionFormDraftValue>;
	private readonly states: FormFieldState[] = [];
	private readonly titleText: Text;
	private readonly baseTitle: string;
	private errors: Record<string, string> = Object.create(null);
	private focusedIndex = 0;
	private countdown: CountdownTimer | undefined;
	private settled = false;
	private _focused = false;

	constructor(
		request: ExtensionFormRequest,
		onSubmit: (values: ExtensionFormValues, timedOut: boolean) => void,
		onCancel: (reason: "user" | "timeout") => void,
		options: ExtensionFormComponentOptions = {},
	) {
		super();
		this.request = request;
		this.onSubmitCallback = onSubmit;
		this.onCancelCallback = onCancel;
		this.tui = options.tui;
		this.timeout = options.timeout;
		this.timeoutAction = options.timeoutAction ?? "cancel";
		this.draft = createExtensionFormDraft(request);

		this.addChild(new DynamicBorder());
		this.addChild(new Spacer(1));

		this.baseTitle = theme.fg("accent", theme.bold(request.title));
		this.titleText = new Text(this.baseTitle, 1, 0);
		this.addChild(this.titleText);
		if (request.description) {
			this.addChild(new Spacer(1));
			this.addChild(new Text(theme.fg("text", request.description), 1, 0));
		}
		this.addChild(new Spacer(1));

		for (const field of request.fields) {
			this.addField(field);
		}

		this.addChild(
			new Text(
				rawKeyHint("↑/↓", "choose") +
					"  " +
					keyHint("tui.input.tab", "next field") +
					"  " +
					keyHint("tui.input.tabBack", "previous field") +
					"  " +
					keyHint("tui.input.submit", request.submitLabel ?? "submit") +
					"  " +
					keyHint("tui.select.cancel", request.cancelLabel ?? "cancel"),
				1,
				0,
			),
		);
		this.addChild(new Spacer(1));
		this.addChild(new DynamicBorder());

		this.startCountdown();
		this.updateViews();
	}

	private addField(field: ExtensionFormField): void {
		const label = new Text("", 1, 0);
		this.addChild(label);
		if (field.description) {
			this.addChild(new Text(theme.fg("muted", field.description), 1, 0));
		}

		let input: Input | undefined;
		let editor: Editor | undefined;
		let valueText: Text | undefined;
		let optionsContainer: Container | undefined;

		if (field.kind === "text" || field.kind === "number") {
			const multiline = field.kind === "text" && field.multiline === true && field.secret !== true && this.tui;
			if (multiline && this.tui) {
				editor = new Editor(this.tui, getEditorTheme(), { paddingX: 0 });
				const initial = this.draft[field.id];
				if (typeof initial === "string" && initial.length > 0) editor.setText(initial);
				this.addChild(editor);
			} else {
				input = new Input({
					prompt: "",
					placeholder: field.kind === "text" ? field.placeholder : undefined,
					mask: field.kind === "text" && field.secret === true ? "*" : undefined,
				});
				const initial = this.draft[field.id];
				if (typeof initial === "string") {
					input.setValue(initial);
					input.setCursor(initial.length);
				}
				input.onSubmit = () => this.advance();
				input.onEscape = () => this.cancel("user");
				this.addChild(input);
			}
		} else if (field.kind === "confirm") {
			valueText = new Text("", 1, 0);
			this.addChild(valueText);
		} else {
			optionsContainer = new Container();
			this.addChild(optionsContainer);
		}

		const errorText = new Text("", 1, 0);
		this.addChild(errorText);
		this.addChild(new Spacer(1));

		let selectIndex = 0;
		if (field.kind === "select") {
			const current = this.draft[field.id];
			const selected = typeof current === "string" ? current : Array.isArray(current) ? current[0] : undefined;
			if (selected !== undefined) {
				const index = field.options.findIndex((option) => option.value === selected);
				if (index !== -1) selectIndex = index;
			}
			selectIndex = firstEnabledIndex(field.options, selectIndex, 1);
		}

		const state: FormFieldState = {
			field,
			label,
			errorText,
			input,
			editor,
			valueText,
			optionsContainer,
			selectIndex,
			editorSubmitted: false,
			pendingEditorText: undefined,
		};
		if (state.editor) {
			state.editor.onSubmit = () => {
				state.editorSubmitted = true;
				this.draft[field.id] = state.pendingEditorText ?? "";
				this.advance();
			};
		}
		this.states.push(state);
	}

	private startCountdown(): void {
		if (this.timeout === undefined || this.timeout <= 0) return;
		this.countdown = new CountdownTimer(
			this.timeout,
			this.tui,
			(seconds) => this.titleText.setText(`${this.baseTitle} ${theme.fg("muted", `(${seconds}s)`)}`),
			() => this.handleTimeout(),
		);
	}

	private resetCountdown(): void {
		if (this.timeout === undefined || this.timeout <= 0) return;
		this.countdown?.dispose();
		this.startCountdown();
	}

	private handleTimeout(): void {
		if (this.settled) return;
		if (this.timeoutAction === "submit") {
			const result = validateExtensionFormDraft(this.request, this.draft);
			const requiredError = this.request.fields.some(
				(field) => field.kind !== "confirm" && field.required === true && result.errors[field.id] !== undefined,
			);
			if (!requiredError) {
				const values = copyExtensionFormValues(result.values);
				for (const id of Object.keys(result.errors)) delete values[id];
				this.settle();
				this.onSubmitCallback(values, true);
				return;
			}
		}
		this.cancel("timeout");
	}

	private settle(): void {
		this.settled = true;
		this.countdown?.dispose();
		this.countdown = undefined;
	}

	private cancel(reason: "user" | "timeout"): void {
		if (this.settled) return;
		this.settle();
		this.onCancelCallback(reason);
	}

	private submit(): void {
		if (this.settled) return;
		const result = validateExtensionFormDraft(this.request, this.draft);
		const errors: Record<string, string> = Object.create(null);
		Object.assign(errors, result.errors);
		this.errors = errors;
		if (!result.valid) {
			const firstError = this.states.findIndex((state) => result.errors[state.field.id] !== undefined);
			if (firstError !== -1) this.setFocusedIndex(firstError);
			this.updateViews();
			return;
		}
		this.settle();
		this.onSubmitCallback(result.values, false);
	}

	private advance(): void {
		if (this.focusedIndex < this.states.length - 1) {
			this.setFocusedIndex(this.focusedIndex + 1);
		} else {
			this.submit();
		}
	}

	private setFocusedIndex(index: number): void {
		if (index === this.focusedIndex) return;
		this.focusedIndex = index;
		this.applyWidgetFocus();
		this.updateViews();
	}

	private moveFocus(delta: 1 | -1): void {
		const count = this.states.length;
		if (count === 0) return;
		const next = (this.focusedIndex + delta + count) % count;
		this.setFocusedIndex(next);
	}

	private moveSelect(delta: 1 | -1): void {
		const state = this.states[this.focusedIndex];
		if (!state || state.field.kind !== "select") return;
		state.selectIndex = firstEnabledIndex(state.field.options, state.selectIndex + delta, delta);
		this.updateViews();
	}

	private toggleSelect(advance: boolean): void {
		const state = this.states[this.focusedIndex];
		if (!state || state.field.kind !== "select") return;
		const option = state.field.options[state.selectIndex];
		if (!option || option.disabled === true) return;
		const current = this.draft[state.field.id];
		if (state.field.multiple === true) {
			const values = Array.isArray(current) ? [...current] : [];
			const index = values.indexOf(option.value);
			if (index === -1) values.push(option.value);
			else values.splice(index, 1);
			this.draft[state.field.id] = values;
		} else {
			this.draft[state.field.id] = option.value;
		}
		this.markEdited(state);
		if (advance) this.advance();
	}

	private markEdited(state: FormFieldState): void {
		if (this.errors[state.field.id] !== undefined) {
			const errors: Record<string, string> = Object.create(null);
			Object.assign(errors, this.errors);
			delete errors[state.field.id];
			this.errors = errors;
		}
		this.resetCountdown();
		this.updateViews();
	}

	private applyWidgetFocus(): void {
		this.states.forEach((state, index) => {
			const active = this._focused && index === this.focusedIndex;
			if (state.input) state.input.focused = active;
			if (state.editor) state.editor.focused = active;
		});
	}

	private updateViews(): void {
		this.states.forEach((state, index) => {
			const active = index === this.focusedIndex;
			const required = state.field.kind !== "confirm" && state.field.required === true ? " *" : "";
			state.label.setText(theme.fg(active ? "accent" : "text", `${state.field.label}${required}`));

			if (state.valueText && state.field.kind === "confirm") {
				const checked = this.draft[state.field.id] === true;
				state.valueText.setText(theme.fg(checked ? "accent" : "muted", checked ? "[x] Yes" : "[ ] No"));
			}

			if (state.optionsContainer && state.field.kind === "select") {
				this.renderOptions(state, state.field);
			}

			state.errorText.setText(this.errors[state.field.id] ? theme.fg("error", this.errors[state.field.id]) : "");
		});
		this.applyWidgetFocus();
		this.tui?.requestRender();
	}

	private renderOptions(state: FormFieldState, field: SelectField): void {
		const container = state.optionsContainer;
		if (!container) return;
		container.clear();
		const current = this.draft[field.id];
		const values = Array.isArray(current) ? current : typeof current === "string" ? [current] : [];
		for (const [index, option] of field.options.entries()) {
			const cursor = index === state.selectIndex;
			const selected =
				field.multiple === true ? values.includes(option.value) : this.draft[field.id] === option.value;
			const marker = field.multiple === true ? (selected ? "[x]" : "[ ]") : selected ? "(•)" : "( )";
			const prefix = cursor ? "→ " : "  ";
			const disabled = option.disabled === true ? " (disabled)" : "";
			const description = option.description ? ` - ${option.description}` : "";
			const color = option.disabled === true ? "muted" : selected ? "accent" : cursor ? "accent" : "text";
			container.addChild(
				new Text(theme.fg(color, `${prefix}${marker} ${option.label}${disabled}${description}`), 1, 0),
			);
		}
	}

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.applyWidgetFocus();
	}

	handleInput(keyData: string): void {
		const kb = getKeybindings();
		if (kb.matches(keyData, "tui.select.cancel")) {
			this.cancel("user");
			return;
		}
		if (kb.matches(keyData, "tui.input.tab")) {
			this.moveFocus(1);
			return;
		}
		if (kb.matches(keyData, "tui.input.tabBack")) {
			this.moveFocus(-1);
			return;
		}

		const state = this.states[this.focusedIndex];
		if (!state) return;

		if (state.field.kind === "confirm") {
			if (kb.matches(keyData, "tui.select.confirm") || kb.matches(keyData, "tui.select.toggle")) {
				this.draft[state.field.id] = this.draft[state.field.id] !== true;
				this.markEdited(state);
				if (kb.matches(keyData, "tui.select.confirm")) this.advance();
			}
			return;
		}

		if (state.field.kind === "select") {
			if (kb.matches(keyData, "tui.select.up")) {
				this.moveSelect(-1);
			} else if (kb.matches(keyData, "tui.select.down")) {
				this.moveSelect(1);
			} else if (kb.matches(keyData, "tui.select.toggle")) {
				this.toggleSelect(false);
			} else if (kb.matches(keyData, "tui.select.confirm")) {
				this.toggleSelect(true);
			}
			return;
		}

		if (state.input) {
			const before = state.input.getValue();
			state.input.handleInput(keyData);
			const after = state.input.getValue();
			this.draft[state.field.id] = after;
			if (after !== before) this.markEdited(state);
			return;
		}
		if (state.editor) {
			state.editorSubmitted = false;
			const before = state.editor.getExpandedText();
			if (kb.matches(keyData, "tui.input.submit")) state.pendingEditorText = before;
			state.editor.handleInput(keyData);
			if (state.editorSubmitted) {
				state.editorSubmitted = false;
				state.pendingEditorText = undefined;
				return;
			}
			state.pendingEditorText = undefined;
			const after = state.editor.getExpandedText();
			this.draft[state.field.id] = after;
			if (after !== before) this.markEdited(state);
		}
	}

	dispose(): void {
		this.settle();
	}
}
