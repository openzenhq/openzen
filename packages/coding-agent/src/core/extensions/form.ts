/**
 * Shared validation and value semantics for extension forms.
 *
 * The TUI component and the RPC bridge use these helpers so a form has one definition of a valid
 * request, a valid submission, and the submitted value shape.
 */

import type {
	ExtensionFormField,
	ExtensionFormRequest,
	ExtensionFormResult,
	ExtensionFormValue,
	ExtensionFormValues,
} from "./types.ts";

/** The editable value of one field before submission. */
export type ExtensionFormDraftValue = string | boolean | string[] | undefined;
export type ExtensionFormDraft = Readonly<Record<string, ExtensionFormDraftValue>>;

export interface ExtensionFormValidation {
	values: ExtensionFormValues;
	errors: Readonly<Record<string, string>>;
	valid: boolean;
}

function compilePattern(pattern: string): RegExp {
	// Like HTML pattern, the expression must match the whole value.
	return new RegExp(`^(?:${pattern})$`, "v");
}

function optionValues(field: Extract<ExtensionFormField, { kind: "select" }>): Set<string> {
	return new Set(field.options.map((option) => option.value));
}

/** Options a submission may choose. Disabled options are display-only. */
function enabledOptionValues(field: Extract<ExtensionFormField, { kind: "select" }>): Set<string> {
	return new Set(field.options.filter((option) => option.disabled !== true).map((option) => option.value));
}

function defaultSelectValues(field: Extract<ExtensionFormField, { kind: "select" }>): readonly string[] {
	const value = field.defaultValue;
	if (value === undefined) return [];
	return typeof value === "string" ? [value] : value;
}

/**
 * Throw for a request that cannot be shown. Duplicate or empty ids, an empty field list, invalid
 * patterns, and malformed select options are programmer errors and reject before a dialog exists.
 */
export function assertValidExtensionFormRequest(request: ExtensionFormRequest): void {
	if (request.fields.length === 0) {
		throw new Error("An extension form needs at least one field");
	}

	const ids = new Set<string>();
	for (const field of request.fields) {
		if (field.id.trim().length === 0) {
			throw new Error(`Extension form field id is empty (label: ${field.label})`);
		}
		if (ids.has(field.id)) {
			throw new Error(`Extension form has a duplicate field id: ${field.id}`);
		}
		ids.add(field.id);

		if (field.kind === "text" && field.pattern !== undefined) {
			try {
				compilePattern(field.pattern);
			} catch (error: unknown) {
				const message = error instanceof Error ? error.message : String(error);
				throw new Error(`Invalid pattern for field ${field.id}: ${message}`);
			}
		}

		if (field.kind === "select") {
			if (field.options.length === 0) {
				throw new Error(`Select field ${field.id} must have at least one option`);
			}
			const values = optionValues(field);
			const enabled = enabledOptionValues(field);
			const seen = new Set<string>();
			for (const option of field.options) {
				if (seen.has(option.value)) {
					throw new Error(`Select field ${field.id} has a duplicate option value: ${option.value}`);
				}
				seen.add(option.value);
			}
			for (const value of defaultSelectValues(field)) {
				if (!values.has(value)) {
					throw new Error(`Select field ${field.id} has a default outside its options: ${value}`);
				}
				if (!enabled.has(value)) {
					throw new Error(`Select field ${field.id} has a default on a disabled option: ${value}`);
				}
			}
		}
	}
}

/** Initial editable values for a validated request. Defaults count as values. */
export function createExtensionFormDraft(request: ExtensionFormRequest): Record<string, ExtensionFormDraftValue> {
	const draft: Record<string, ExtensionFormDraftValue> = Object.create(null);
	for (const field of request.fields) {
		switch (field.kind) {
			case "text":
				draft[field.id] = field.defaultValue ?? "";
				break;
			case "number":
				draft[field.id] = field.defaultValue === undefined ? "" : String(field.defaultValue);
				break;
			case "confirm":
				draft[field.id] = field.defaultValue ?? false;
				break;
			case "select": {
				const defaults = defaultSelectValues(field);
				draft[field.id] = field.multiple ? [...defaults] : defaults[0];
				break;
			}
		}
	}
	return draft;
}

function normalizeText(value: string, multiline: boolean): string {
	return multiline ? value.replace(/\r\n/g, "\n") : value;
}

function validateTextField(
	field: Extract<ExtensionFormField, { kind: "text" }>,
	draft: ExtensionFormDraftValue,
): { value?: string; error?: string } {
	const raw = typeof draft === "string" ? draft : "";
	const value = normalizeText(raw, field.multiline === true);

	if (field.required === true && value.trim().length === 0) {
		return { value, error: "Required" };
	}
	if (field.minLength !== undefined && value.length < field.minLength) {
		return { value, error: `Must be at least ${field.minLength} characters` };
	}
	if (field.maxLength !== undefined && value.length > field.maxLength) {
		return { value, error: `Must be at most ${field.maxLength} characters` };
	}
	if (field.pattern !== undefined && value.length > 0) {
		let pattern: RegExp;
		try {
			pattern = compilePattern(field.pattern);
		} catch {
			return { value, error: "Invalid pattern" };
		}
		if (!pattern.test(value)) {
			return { value, error: "Does not match the required format" };
		}
	}
	return { value };
}

function validateNumberField(
	field: Extract<ExtensionFormField, { kind: "number" }>,
	draft: ExtensionFormDraftValue,
): { value?: number; error?: string } {
	const raw = typeof draft === "string" ? draft.trim() : "";
	if (raw.length === 0) {
		return field.required === true ? { error: "Required" } : {};
	}

	const value = Number(raw);
	if (!Number.isFinite(value)) {
		return { error: "Enter a number" };
	}
	if (field.integer === true && !Number.isInteger(value)) {
		return { error: "Must be a whole number" };
	}
	if (field.min !== undefined && value < field.min) {
		return { error: `Must be at least ${field.min}` };
	}
	if (field.max !== undefined && value > field.max) {
		return { error: `Must be at most ${field.max}` };
	}
	return { value };
}

function validateSelectField(
	field: Extract<ExtensionFormField, { kind: "select" }>,
	draft: ExtensionFormDraftValue,
): { value?: ExtensionFormValue; error?: string } {
	const allowed = enabledOptionValues(field);

	if (field.multiple === true) {
		const values = Array.isArray(draft) ? draft : [];
		if (field.required === true && values.length === 0) {
			return { value: [...values], error: "Required" };
		}
		if (values.some((value) => !allowed.has(value))) {
			return { value: [...values], error: "Choose only the listed options" };
		}
		return { value: [...values] };
	}

	const value = typeof draft === "string" ? draft : undefined;
	if (value === undefined) {
		return field.required === true ? { error: "Required" } : {};
	}
	if (!allowed.has(value)) {
		return { error: "Choose one of the listed options" };
	}
	return { value };
}

/** Validate a draft and produce the submitted values. Invalid fields keep the dialog open. */
export function validateExtensionFormDraft(
	request: ExtensionFormRequest,
	draft: ExtensionFormDraft,
): ExtensionFormValidation {
	const values: Record<string, ExtensionFormValue> = Object.create(null);
	const errors: Record<string, string> = Object.create(null);

	for (const field of request.fields) {
		const current = draft[field.id];
		switch (field.kind) {
			case "text": {
				const result = validateTextField(field, current);
				values[field.id] = result.value ?? "";
				if (result.error) errors[field.id] = result.error;
				break;
			}
			case "number": {
				const result = validateNumberField(field, current);
				if (result.value !== undefined) values[field.id] = result.value;
				if (result.error) errors[field.id] = result.error;
				break;
			}
			case "select": {
				const result = validateSelectField(field, current);
				if (result.value !== undefined) values[field.id] = result.value;
				if (result.error) errors[field.id] = result.error;
				break;
			}
			case "confirm": {
				values[field.id] = typeof current === "boolean" ? current : false;
				break;
			}
		}
	}

	return {
		values,
		errors,
		valid: Object.keys(errors).length === 0,
	};
}

/**
 * Validate a submitted `formResult` against its request at the RPC wire boundary.
 * Returns an error message, or undefined when the values satisfy the request.
 */
export function validateExtensionFormValues(
	request: ExtensionFormRequest,
	values: ExtensionFormValues,
): string | undefined {
	const fields = new Map(request.fields.map((field) => [field.id, field]));
	for (const key of Object.keys(values)) {
		if (!fields.has(key)) return `Unknown form field: ${key}`;
	}

	const draft: Record<string, ExtensionFormDraftValue> = Object.create(null);
	for (const field of request.fields) {
		// A submitted values object may have a normal prototype; never read Object.prototype
		// members for field ids such as "constructor" or "__proto__".
		const value = Object.hasOwn(values, field.id) ? values[field.id] : undefined;
		switch (field.kind) {
			case "text":
				if (typeof value !== "string") return `Form field ${field.id} must be a string`;
				draft[field.id] = value;
				break;
			case "number":
				if (value === undefined) break;
				if (typeof value !== "number" || !Number.isFinite(value)) {
					return `Form field ${field.id} must be a number`;
				}
				draft[field.id] = String(value);
				break;
			case "confirm":
				if (typeof value !== "boolean") return `Form field ${field.id} must be a boolean`;
				draft[field.id] = value;
				break;
			case "select":
				if (field.multiple === true) {
					if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
						return `Form field ${field.id} must be a string array`;
					}
					draft[field.id] = [...value];
				} else if (value !== undefined) {
					if (typeof value !== "string") return `Form field ${field.id} must be a string`;
					draft[field.id] = value;
				}
				break;
		}
	}

	const result = validateExtensionFormDraft(request, draft);
	if (result.valid) return undefined;
	const first = Object.entries(result.errors)[0];
	return first ? `Invalid form field ${first[0]}: ${first[1]}` : "Invalid form values";
}

function isFormValue(value: unknown): value is ExtensionFormValue {
	return (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean" ||
		(Array.isArray(value) && value.every((item) => typeof item === "string"))
	);
}

/** Copy submitted values into a null-prototype record for the extension boundary. */
export function copyExtensionFormValues(values: ExtensionFormValues): Record<string, ExtensionFormValue> {
	const copy: Record<string, ExtensionFormValue> = Object.create(null);
	Object.assign(copy, values);
	return copy;
}

/** Wire-input guard for an RPC `formResult`. */
export function isExtensionFormResult(value: unknown): value is ExtensionFormResult {
	if (typeof value !== "object" || value === null) return false;
	const candidate = value as Record<string, unknown>;
	if (candidate.status === "submitted") {
		if (candidate.timedOut !== true && candidate.timedOut !== false) return false;
		const values = candidate.values;
		if (typeof values !== "object" || values === null || Array.isArray(values)) return false;
		return Object.values(values as Record<string, unknown>).every(isFormValue);
	}
	if (candidate.status === "cancelled") {
		return (
			candidate.reason === "user" ||
			candidate.reason === "abort" ||
			candidate.reason === "timeout" ||
			candidate.reason === "invalid"
		);
	}
	if (candidate.status === "unavailable") {
		return candidate.reason === "headless" || candidate.reason === "host_unsupported";
	}
	return false;
}
