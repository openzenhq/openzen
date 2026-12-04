import { type Component, Container, Text } from "@openzenhq/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createExtensionFormDraft,
	validateExtensionFormDraft,
	validateExtensionFormValues,
} from "../src/core/extensions/form.ts";
import type { ExtensionFormOptions, ExtensionFormRequest, ExtensionFormResult } from "../src/core/extensions/types.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { createHarness } from "./suite/harness.ts";

interface DialogEntry {
	component: Component & { dispose?(): void };
	blocked: unknown;
}

type FormDialogContext = {
	extensionDialogs: DialogEntry[];
	editorContainer: Container;
	editor: Component & { getText(): string; setText(text: string): void };
	focused: Component | undefined;
	ui: {
		setFocus: (component: Component) => void;
		requestRender: () => void;
	};
	programStatus: { setBlocked: ReturnType<typeof vi.fn> };
	disposeActiveSelector: () => void;
};

type FormDialogMethods = {
	showExtensionForm(request: ExtensionFormRequest, opts?: ExtensionFormOptions): Promise<ExtensionFormResult>;
};

function createContext(): FormDialogContext & FormDialogMethods {
	const prototype = InteractiveMode.prototype as unknown as Record<string, unknown>;
	let editorText = "";
	const editor = Object.assign(new Text("editor"), {
		getText: () => editorText,
		setText: (text: string) => {
			editorText = text;
		},
	});
	const context: FormDialogContext = {
		extensionDialogs: [],
		editorContainer: new Container(),
		editor,
		focused: undefined,
		ui: {
			setFocus: (component) => {
				context.focused = component;
			},
			requestRender: vi.fn(),
		},
		programStatus: { setBlocked: vi.fn() },
		disposeActiveSelector: vi.fn(),
	};
	return new Proxy(context, {
		get(target, key, receiver) {
			if (key in target) return Reflect.get(target, key, receiver);
			const value = prototype[key as string];
			return typeof value === "function" ? value.bind(receiver) : value;
		},
	}) as FormDialogContext & FormDialogMethods;
}

function visible(context: FormDialogContext): string {
	expect(context.editorContainer.children).toEqual([context.focused]);
	return (context.focused?.render(80) ?? []).join("\n");
}

function textRequest(): ExtensionFormRequest {
	return {
		title: "Profile",
		fields: [
			{ kind: "text", id: "name", label: "Name", defaultValue: "Ada" },
			{ kind: "number", id: "age", label: "Age" },
			{ kind: "confirm", id: "agree", label: "Agree", defaultValue: true },
			{
				kind: "select",
				id: "color",
				label: "Color",
				options: [
					{ value: "red", label: "Red" },
					{ value: "blue", label: "Blue" },
				],
				defaultValue: "blue",
			},
			{
				kind: "select",
				id: "tags",
				label: "Tags",
				multiple: true,
				options: [
					{ value: "a", label: "A" },
					{ value: "b", label: "B" },
				],
				defaultValue: ["a"],
			},
			{ kind: "text", id: "empty", label: "Empty" },
			{ kind: "text", id: "token", label: "Token", secret: true },
		],
	};
}

describe("extension form request validation", () => {
	beforeAll(() => initTheme("dark"));

	const invalidRequests: Array<{ name: string; request: ExtensionFormRequest; message: RegExp }> = [
		{
			name: "empty field list",
			request: { title: "Empty", fields: [] },
			message: /at least one field/i,
		},
		{
			name: "empty id",
			request: { title: "Empty id", fields: [{ kind: "text", id: "", label: "Name" }] },
			message: /empty/i,
		},
		{
			name: "duplicate id",
			request: {
				title: "Duplicate",
				fields: [
					{ kind: "text", id: "name", label: "Name" },
					{ kind: "number", id: "name", label: "Age" },
				],
			},
			message: /duplicate/i,
		},
		{
			name: "invalid pattern",
			request: { title: "Pattern", fields: [{ kind: "text", id: "code", label: "Code", pattern: "(" }] },
			message: /pattern/i,
		},
		{
			name: "select without options",
			request: {
				title: "Select",
				fields: [{ kind: "select", id: "choice", label: "Choice", options: [] }],
			},
			message: /option/i,
		},
		{
			name: "select with duplicate values",
			request: {
				title: "Select",
				fields: [
					{
						kind: "select",
						id: "choice",
						label: "Choice",
						options: [
							{ value: "a", label: "A" },
							{ value: "a", label: "Again" },
						],
					},
				],
			},
			message: /duplicate/i,
		},
		{
			name: "select default outside the options",
			request: {
				title: "Select",
				fields: [
					{
						kind: "select",
						id: "choice",
						label: "Choice",
						options: [{ value: "a", label: "A" }],
						defaultValue: "missing",
					},
				],
			},
			message: /default/i,
		},
		{
			name: "select default on a disabled option",
			request: {
				title: "Select",
				fields: [
					{
						kind: "select",
						id: "choice",
						label: "Choice",
						options: [
							{ value: "a", label: "A" },
							{ value: "b", label: "B", disabled: true },
						],
						defaultValue: "b",
					},
				],
			},
			message: /disabled/i,
		},
	];

	for (const { name, request, message } of invalidRequests) {
		it(`rejects ${name} before showing a dialog`, async () => {
			const context = createContext();
			await expect(context.showExtensionForm(request)).rejects.toThrow(message);
			expect(context.extensionDialogs).toHaveLength(0);
			expect(context.focused).toBeUndefined();
		});
	}
});

describe("extension form values and focus", () => {
	beforeAll(() => initTheme("dark"));

	it("collects every field kind, applies defaults, and masks secrets", async () => {
		const context = createContext();
		const result = context.showExtensionForm(textRequest());

		context.focused?.handleInput?.("\t");
		context.focused?.handleInput?.("4");
		context.focused?.handleInput?.("2");
		context.focused?.handleInput?.("\t");
		context.focused?.handleInput?.(" ");
		context.focused?.handleInput?.("\t");
		context.focused?.handleInput?.("\t");
		context.focused?.handleInput?.(" ");
		context.focused?.handleInput?.("\t");
		context.focused?.handleInput?.("\t");
		context.focused?.handleInput?.("h");
		context.focused?.handleInput?.("u");
		context.focused?.handleInput?.("n");
		context.focused?.handleInput?.("t");
		context.focused?.handleInput?.("e");
		context.focused?.handleInput?.("r");
		context.focused?.handleInput?.("2");

		const rendered = visible(context);
		expect(rendered).not.toContain("hunter2");
		expect(rendered).toContain("*******");

		context.focused?.handleInput?.("\r");

		await expect(result).resolves.toEqual({
			status: "submitted",
			values: {
				name: "Ada",
				age: 42,
				agree: false,
				color: "blue",
				tags: [],
				empty: "",
				token: "hunter2",
			},
			timedOut: false,
		});
		expect(context.extensionDialogs).toHaveLength(0);
		expect(context.focused).toBe(context.editor);
	});

	it("keeps the dialog open and shows field errors until required text is valid", async () => {
		const context = createContext();
		const result = context.showExtensionForm({
			title: "Required",
			fields: [{ kind: "text", id: "name", label: "Name", required: true }],
		});

		let settled = false;
		void result.then(() => {
			settled = true;
		});

		context.focused?.handleInput?.("\r");
		await Promise.resolve();

		expect(settled).toBe(false);
		expect(context.extensionDialogs).toHaveLength(1);
		expect(visible(context)).toContain("Required");

		context.focused?.handleInput?.("o");
		context.focused?.handleInput?.("k");
		context.focused?.handleInput?.("\r");

		await expect(result).resolves.toEqual({
			status: "submitted",
			values: { name: "ok" },
			timedOut: false,
		});
	});

	it("uses custom submit and cancel labels in the hint", async () => {
		const context = createContext();
		const result = context.showExtensionForm({
			title: "Labels",
			submitLabel: "Save",
			cancelLabel: "Discard",
			fields: [{ kind: "text", id: "name", label: "Name" }],
		});

		const rendered = visible(context);
		expect(rendered).toContain("Save");
		expect(rendered).toContain("Discard");

		context.focused?.handleInput?.("\x1b");
		await expect(result).resolves.toEqual({ status: "cancelled", reason: "user" });
	});

	it("puts the cursor at the end of a default value", async () => {
		const context = createContext();
		const result = context.showExtensionForm({
			title: "Default cursor",
			fields: [{ kind: "text", id: "name", label: "Name", defaultValue: "Ada" }],
		});

		context.focused?.handleInput?.("X");
		context.focused?.handleInput?.("\r");

		await expect(result).resolves.toEqual({
			status: "submitted",
			values: { name: "AdaX" },
			timedOut: false,
		});
	});

	it("treats Object.prototype names as ordinary field ids in the UI", async () => {
		const context = createContext();
		const result = context.showExtensionForm({
			title: "Prototype names",
			fields: [
				{ kind: "text", id: "__proto__", label: "Proto" },
				{ kind: "text", id: "constructor", label: "Constructor" },
			],
		});

		expect(visible(context)).not.toContain("[object Object]");
		context.focused?.handleInput?.("a");
		context.focused?.handleInput?.("\t");
		context.focused?.handleInput?.("b");
		context.focused?.handleInput?.("\r");

		const resolved = await result;
		expect(resolved.status).toBe("submitted");
		if (resolved.status === "submitted") {
			expect(Object.getOwnPropertyDescriptor(resolved.values, "__proto__")?.value).toBe("a");
			expect(Object.getOwnPropertyDescriptor(resolved.values, "constructor")?.value).toBe("b");
			expect(Object.getPrototypeOf(resolved.values)).toBeNull();
		}
	});

	it("moves focus backward with Shift+Tab", async () => {
		const context = createContext();
		const result = context.showExtensionForm({
			title: "Tab focus",
			fields: [
				{ kind: "text", id: "first", label: "First" },
				{ kind: "text", id: "second", label: "Second" },
			],
		});
		const form = context.focused;

		form?.handleInput?.("\t");
		form?.handleInput?.("B");
		form?.handleInput?.("\x1b[Z");
		form?.handleInput?.("A");
		form?.handleInput?.("\t");
		form?.handleInput?.("\r");
		form?.handleInput?.("\r");

		await expect(result).resolves.toEqual({
			status: "submitted",
			values: { first: "A", second: "B" },
			timedOut: false,
		});
	});

	it("keeps a multiline value when Enter advances to the next field", async () => {
		const context = createContext();
		const result = context.showExtensionForm({
			title: "Multiline",
			fields: [
				{ kind: "text", id: "body", label: "Body", multiline: true },
				{ kind: "text", id: "name", label: "Name" },
			],
		});

		for (const char of "hello") context.focused?.handleInput?.(char);
		context.focused?.handleInput?.("\r");
		for (const char of "Ada") context.focused?.handleInput?.(char);
		context.focused?.handleInput?.("\r");

		await expect(result).resolves.toEqual({
			status: "submitted",
			values: { body: "hello", name: "Ada" },
			timedOut: false,
		});
	});

	it("submits large pasted multiline text instead of the paste marker", async () => {
		const context = createContext();
		const result = context.showExtensionForm({
			title: "Paste",
			fields: [{ kind: "text", id: "body", label: "Body", multiline: true }],
		});
		const pasted = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n");

		context.focused?.handleInput?.(`\x1b[200~${pasted}\x1b[201~`);
		context.focused?.handleInput?.("\r");

		await expect(result).resolves.toEqual({
			status: "submitted",
			values: { body: pasted },
			timedOut: false,
		});
	});

	it("preserves non-ASCII input and renders at narrow widths", async () => {
		const context = createContext();
		const result = context.showExtensionForm({
			title: "Unicode form",
			fields: [{ kind: "text", id: "name", label: "Name" }],
		});

		expect((context.focused?.render(20) ?? []).join("\n")).toContain("Unicode");

		context.focused?.handleInput?.("日");
		context.focused?.handleInput?.("本");
		context.focused?.handleInput?.("語");
		context.focused?.handleInput?.("\r");

		await expect(result).resolves.toEqual({
			status: "submitted",
			values: { name: "日本語" },
			timedOut: false,
		});
	});

	it("cancels with user when Escape is pressed", async () => {
		const context = createContext();
		const result = context.showExtensionForm({
			title: "Cancel me",
			fields: [{ kind: "text", id: "name", label: "Name" }],
		});

		context.focused?.handleInput?.("\x1b");

		await expect(result).resolves.toEqual({ status: "cancelled", reason: "user" });
		expect(context.extensionDialogs).toHaveLength(0);
	});

	it("cancels with abort when the signal aborts", async () => {
		const context = createContext();
		const controller = new AbortController();
		const result = context.showExtensionForm(
			{ title: "Abort me", fields: [{ kind: "text", id: "name", label: "Name" }] },
			{ signal: controller.signal },
		);

		controller.abort();

		await expect(result).resolves.toEqual({ status: "cancelled", reason: "abort" });
		expect(context.extensionDialogs).toHaveLength(0);
	});
});

describe("extension form timeout", () => {
	beforeAll(() => initTheme("dark"));
	afterEach(() => vi.useRealTimers());

	it("cancels on timeout by default", async () => {
		vi.useFakeTimers();
		const context = createContext();
		const result = context.showExtensionForm(
			{ title: "Timeout", fields: [{ kind: "text", id: "name", label: "Name" }] },
			{ timeout: 3_000 },
		);

		await vi.advanceTimersByTimeAsync(3_000);

		await expect(result).resolves.toEqual({ status: "cancelled", reason: "timeout" });
		expect(context.extensionDialogs).toHaveLength(0);
	});

	it("submits current values when every field is valid and timeoutAction is submit", async () => {
		vi.useFakeTimers();
		const context = createContext();
		const result = context.showExtensionForm(
			{
				title: "Timeout submit",
				fields: [
					{ kind: "text", id: "name", label: "Name", defaultValue: "Ada" },
					{ kind: "confirm", id: "agree", label: "Agree", defaultValue: true },
				],
			},
			{ timeout: 3_000, timeoutAction: "submit" },
		);

		await vi.advanceTimersByTimeAsync(3_000);

		await expect(result).resolves.toEqual({
			status: "submitted",
			values: { name: "Ada", agree: true },
			timedOut: true,
		});
		const resolved = await result;
		if (resolved.status === "submitted") expect(Object.getPrototypeOf(resolved.values)).toBeNull();
	});

	it("submits when every required field is valid even if an optional field is invalid", async () => {
		vi.useFakeTimers();
		const context = createContext();
		const result = context.showExtensionForm(
			{
				title: "Timeout optional",
				fields: [
					{ kind: "text", id: "name", label: "Name", defaultValue: "Ada", required: true },
					{ kind: "number", id: "age", label: "Age" },
				],
			},
			{ timeout: 3_000, timeoutAction: "submit" },
		);

		context.focused?.handleInput?.("\t");
		for (const char of "abc") context.focused?.handleInput?.(char);
		await vi.advanceTimersByTimeAsync(3_000);

		await expect(result).resolves.toEqual({
			status: "submitted",
			values: { name: "Ada" },
			timedOut: true,
		});
	});

	it("cancels on timeout when a required field is invalid even with submit", async () => {
		vi.useFakeTimers();
		const context = createContext();
		const result = context.showExtensionForm(
			{
				title: "Timeout invalid",
				fields: [{ kind: "text", id: "name", label: "Name", required: true }],
			},
			{ timeout: 3_000, timeoutAction: "submit" },
		);

		await vi.advanceTimersByTimeAsync(3_000);

		await expect(result).resolves.toEqual({ status: "cancelled", reason: "timeout" });
	});

	it("resets the countdown when the user edits a field", async () => {
		vi.useFakeTimers();
		const context = createContext();
		const result = context.showExtensionForm(
			{ title: "Reset", fields: [{ kind: "text", id: "name", label: "Name" }] },
			{ timeout: 3_000 },
		);

		let outcome: ExtensionFormResult | undefined;
		void result.then((value) => {
			outcome = value;
		});

		await vi.advanceTimersByTimeAsync(2_000);
		context.focused?.handleInput?.("a");
		await vi.advanceTimersByTimeAsync(2_000);
		expect(outcome).toBeUndefined();

		await vi.advanceTimersByTimeAsync(1_000);
		await expect(result).resolves.toEqual({ status: "cancelled", reason: "timeout" });
	});
});

describe("extension form validation predicates", () => {
	const request: ExtensionFormRequest = {
		title: "Validation",
		fields: [
			{ kind: "text", id: "required", label: "Required", required: true },
			{ kind: "text", id: "short", label: "Short", minLength: 3, maxLength: 4 },
			{ kind: "text", id: "patterned", label: "Patterned", pattern: "[A-Z]{2}" },
			{ kind: "number", id: "whole", label: "Whole", integer: true, min: 2, max: 8 },
			{ kind: "number", id: "optional", label: "Optional" },
			{
				kind: "select",
				id: "single",
				label: "Single",
				required: true,
				options: [{ value: "a", label: "A" }],
			},
			{
				kind: "select",
				id: "multiple",
				label: "Multiple",
				multiple: true,
				required: true,
				options: [
					{ value: "a", label: "A" },
					{ value: "b", label: "B" },
				],
			},
			{ kind: "confirm", id: "confirmed", label: "Confirmed" },
		],
	};

	it("reports required, range, length, pattern, integer, and select errors", () => {
		const draft = {
			required: "   ",
			short: "x",
			patterned: "lower",
			whole: "2.5",
			optional: "not a number",
			single: undefined,
			multiple: [],
			confirmed: false,
		};
		const result = validateExtensionFormDraft(request, draft);

		expect(result.valid).toBe(false);
		expect(result.errors.required).toMatch(/required/i);
		expect(result.errors.short).toMatch(/at least 3/i);
		expect(result.errors.patterned).toMatch(/format/i);
		expect(result.errors.whole).toMatch(/whole number/i);
		expect(result.errors.optional).toMatch(/number/i);
		expect(result.errors.single).toMatch(/required|choose/i);
		expect(result.errors.multiple).toMatch(/required|choose/i);
		expect(result.errors.confirmed).toBeUndefined();
	});

	it("accepts valid values and applies field value semantics", () => {
		const result = validateExtensionFormDraft(request, {
			required: "ok",
			short: "abcd",
			patterned: "AB",
			whole: "8",
			optional: "",
			single: "a",
			multiple: ["a", "b"],
			confirmed: true,
		});

		expect(result.valid).toBe(true);
		expect(result.values).toEqual({
			required: "ok",
			short: "abcd",
			patterned: "AB",
			whole: 8,
			single: "a",
			multiple: ["a", "b"],
			confirmed: true,
		});
	});

	it("rejects submitted disabled select options but accepts enabled ones", () => {
		const request: ExtensionFormRequest = {
			title: "Disabled options",
			fields: [
				{
					kind: "select",
					id: "single",
					label: "Single",
					options: [
						{ value: "a", label: "A" },
						{ value: "b", label: "B", disabled: true },
					],
				},
				{
					kind: "select",
					id: "multiple",
					label: "Multiple",
					multiple: true,
					options: [
						{ value: "a", label: "A" },
						{ value: "b", label: "B", disabled: true },
					],
				},
			],
		};

		expect(validateExtensionFormDraft(request, { single: "b", multiple: ["a"] }).errors.single).toMatch(/choose/i);
		expect(validateExtensionFormDraft(request, { single: "a", multiple: ["a", "b"] }).errors.multiple).toMatch(
			/choose/i,
		);
		expect(validateExtensionFormValues(request, { single: "b", multiple: ["a"] })).toMatch(/single/i);
		expect(validateExtensionFormValues(request, { single: "a", multiple: ["a"] })).toBeUndefined();
	});

	it("omits an empty optional number and keeps empty text", () => {
		const result = validateExtensionFormDraft(
			{
				title: "Values",
				fields: [
					{ kind: "text", id: "text", label: "Text" },
					{ kind: "number", id: "number", label: "Number" },
					{ kind: "confirm", id: "confirm", label: "Confirm" },
					{
						kind: "select",
						id: "single",
						label: "Single",
						options: [{ value: "a", label: "A" }],
					},
					{
						kind: "select",
						id: "multiple",
						label: "Multiple",
						multiple: true,
						options: [{ value: "a", label: "A" }],
					},
				],
			},
			{
				text: "",
				number: "",
				confirm: false,
				single: undefined,
				multiple: [],
			},
		);

		expect(result.valid).toBe(true);
		expect(result.values).toEqual({ text: "", confirm: false, multiple: [] });
	});

	it("treats __proto__ as an ordinary field id", () => {
		const request: ExtensionFormRequest = {
			title: "Proto",
			fields: [{ kind: "text", id: "__proto__", label: "Name", required: true }],
		};
		const draft = createExtensionFormDraft(request);

		expect(Object.hasOwn(draft, "__proto__")).toBe(true);
		const result = validateExtensionFormDraft(request, draft);
		expect(Object.hasOwn(result.errors, "__proto__")).toBe(true);
		expect(Object.getOwnPropertyDescriptor(result.errors, "__proto__")?.value).toMatch(/required/i);
		expect(result.valid).toBe(false);
	});

	it("does not read Object.prototype members for omitted optional fields", () => {
		const request: ExtensionFormRequest = {
			title: "Prototype values",
			fields: [
				{ kind: "number", id: "constructor", label: "Count" },
				{
					kind: "select",
					id: "toString",
					label: "Choice",
					options: [{ value: "a", label: "A" }],
				},
			],
		};

		expect(validateExtensionFormValues(request, {})).toBeUndefined();
		expect(validateExtensionFormValues(request, { constructor: 3, toString: "a" })).toBeUndefined();
	});

	it("normalizes CRLF in multiline text at the host boundary", () => {
		const draft = createExtensionFormDraft({
			title: "Multiline",
			fields: [{ kind: "text", id: "body", label: "Body", multiline: true, defaultValue: "a\r\nb" }],
		});
		const result = validateExtensionFormDraft(
			{ title: "Multiline", fields: [{ kind: "text", id: "body", label: "Body", multiline: true }] },
			draft,
		);

		expect(result.values.body).toBe("a\nb");
	});
});

describe("headless form context", () => {
	it("returns unavailable/headless immediately", async () => {
		const harness = await createHarness();
		try {
			const result = await harness.session.extensionRunner.getUIContext().form({
				title: "Headless",
				fields: [{ kind: "text", id: "name", label: "Name" }],
			});
			expect(result).toEqual({ status: "unavailable", reason: "headless" });
		} finally {
			harness.cleanup();
		}
	});

	it("rejects an invalid request before returning unavailable", async () => {
		const harness = await createHarness();
		try {
			await expect(
				harness.session.extensionRunner.getUIContext().form({
					title: "Invalid",
					fields: [],
				}),
			).rejects.toThrow(/at least one field/i);
		} finally {
			harness.cleanup();
		}
	});

	for (const mode of ["print", "json"] as const) {
		it(`returns unavailable/headless in ${mode} mode`, async () => {
			const harness = await createHarness();
			try {
				await harness.session.bindExtensions({ mode });
				const result = await harness.session.extensionRunner.getUIContext().form({
					title: "Headless",
					fields: [{ kind: "text", id: "name", label: "Name" }],
				});
				expect(result).toEqual({ status: "unavailable", reason: "headless" });
			} finally {
				harness.cleanup();
			}
		});
	}
});
