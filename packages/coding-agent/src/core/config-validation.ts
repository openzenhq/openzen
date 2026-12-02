/**
 * Non-destructive settings validation shared by the runtime loader and doctor.
 *
 * The contract is deliberately narrow: unknown keys are kept and reported, only the smallest
 * invalid known leaf is pruned, and user data never makes validation throw. Values are never
 * echoed in messages because a settings file can contain credentials.
 */

import { Value } from "typebox/value";
import { stripBom } from "../utils/text.ts";
import { SettingsSchema } from "./settings-schema.ts";

export type SettingsIssueKind = "unknown-key" | "invalid-value";

export interface SettingsValidationIssue {
	kind: SettingsIssueKind;
	/** Dotted path inside the settings document, for example `compaction.reserveTokens`. */
	path: string;
}

export interface ParsedSettingsFile {
	/** The envelope version, when it is a positive integer. Absent otherwise. */
	schemaVersion?: number;
	/** The runtime settings with the envelope removed; unknown keys are retained. */
	settings: Record<string, unknown>;
	issues: SettingsValidationIssue[];
}

export interface SettingsValidationResult {
	/** The input document with only invalid known leaves removed. Unknown keys stay. */
	settings: Record<string, unknown>;
	issues: SettingsValidationIssue[];
	/** Dotted paths whose values were removed. */
	pruned: string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse a settings file and split its envelope. Unparseable JSON and non-object documents are
 * failures (the caller quarantines them); an invalid `schemaVersion` is a prunable leaf.
 */
export function parseSettingsFile(content: string): ParsedSettingsFile {
	let parsed: unknown;
	try {
		parsed = JSON.parse(stripBom(content));
	} catch {
		// The parser's message can quote the invalid input, which may contain credentials.
		throw new Error("Settings file is not valid JSON");
	}
	if (!isPlainObject(parsed)) {
		throw new Error("Settings file must contain a JSON object");
	}

	const { schemaVersion, ...settings } = parsed;
	const issues: SettingsValidationIssue[] = [];
	if (schemaVersion === undefined) return { settings, issues };
	if (!Number.isInteger(schemaVersion) || (schemaVersion as number) < 1) {
		issues.push({ kind: "invalid-value", path: "schemaVersion" });
		return { settings, issues };
	}
	return { schemaVersion: schemaVersion as number, settings, issues };
}

/** Serialize runtime settings with the current file format version. */
export function serializeSettingsFile(settings: Record<string, unknown>, schemaVersion: number): string {
	return JSON.stringify({ schemaVersion, ...settings }, null, 2);
}

/** One warning line per issue, naming the file and dotted path but never the value. */
export function formatSettingsIssue(issue: SettingsValidationIssue, filePath: string): string {
	const setting = issue.path || "<root>";
	return issue.kind === "unknown-key"
		? `Unknown setting "${setting}" in ${filePath}; keeping it.`
		: `Invalid value for setting "${setting}" in ${filePath}; using the default.`;
}

type JsonSchema = Record<string, unknown>;

/** The object branch of a schema, resolving Intersect/Union wrappers used by TypeBox. */
function objectShape(schema: unknown): JsonSchema | undefined {
	if (!isPlainObject(schema)) return undefined;
	if (schema.type === "object" && isPlainObject(schema.properties)) return schema;
	for (const key of ["anyOf", "oneOf", "allOf"]) {
		const branches = schema[key];
		if (!Array.isArray(branches)) continue;
		for (const branch of branches) {
			const shape = objectShape(branch);
			if (shape) return shape;
		}
	}
	return undefined;
}

function joinPath(prefix: string, key: string): string {
	return prefix === "" ? key : `${prefix}.${key}`;
}

/**
 * Walk fixed object schemas and report every key that the schema does not define. Record maps
 * (`patternProperties`) and array contents are user-defined and are not scanned for unknown keys.
 */
function collectUnknownKeys(
	schema: unknown,
	value: Record<string, unknown>,
	path: string,
	issues: SettingsValidationIssue[],
): void {
	const shape = objectShape(schema);
	if (!shape) return;
	// A record map accepts any key by design; its values are validated separately.
	if (isPlainObject(shape.patternProperties)) return;
	if (isPlainObject(shape.additionalProperties)) return;
	const properties = shape.properties;
	if (!isPlainObject(properties)) return;

	for (const [key, child] of Object.entries(value)) {
		if (!Object.hasOwn(properties, key)) {
			issues.push({ kind: "unknown-key", path: joinPath(path, key) });
			continue;
		}
		if (isPlainObject(child)) collectUnknownKeys(properties[key], child, joinPath(path, key), issues);
	}
}

function decodePointerSegment(segment: string): string {
	return segment.replaceAll("~1", "/").replaceAll("~0", "~");
}

function parsePointer(pointer: string): string[] {
	if (!pointer.startsWith("/")) return [];
	return pointer.slice(1).split("/").map(decodePointerSegment);
}

function isPrefix(prefix: readonly string[], path: readonly string[]): boolean {
	if (prefix.length >= path.length) return false;
	return prefix.every((segment, index) => segment === path[index]);
}

function deleteAtPointer(root: Record<string, unknown>, segments: readonly string[]): boolean {
	let current: unknown = root;
	for (let index = 0; index < segments.length - 1; index++) {
		const segment = segments[index]!;
		if (Array.isArray(current)) {
			const arrayIndex = Number(segment);
			if (!Number.isInteger(arrayIndex)) return false;
			current = current[arrayIndex];
		} else if (isPlainObject(current)) {
			current = current[segment];
		} else {
			return false;
		}
	}
	if (current === undefined || current === null) return false;

	const last = segments[segments.length - 1]!;
	if (Array.isArray(current)) {
		const arrayIndex = Number(last);
		if (!Number.isInteger(arrayIndex) || arrayIndex < 0 || arrayIndex >= current.length) return false;
		current.splice(arrayIndex, 1);
		return true;
	}
	if (isPlainObject(current)) {
		if (!Object.hasOwn(current, last)) return false;
		delete current[last];
		return true;
	}
	return false;
}

/** Order deletions so a deleted parent suppresses its children and array splices use descending indices. */
function compareDeletions(left: readonly string[], right: readonly string[]): number {
	if (left.length !== right.length) return left.length - right.length;
	const leftParent = left.slice(0, -1).join("/");
	const rightParent = right.slice(0, -1).join("/");
	if (leftParent !== rightParent) return leftParent.localeCompare(rightParent);
	const leftIndex = Number(left[left.length - 1]);
	const rightIndex = Number(right[right.length - 1]);
	if (Number.isInteger(leftIndex) && Number.isInteger(rightIndex)) return rightIndex - leftIndex;
	return 0;
}

/**
 * Validate known settings leaves against the runtime schema. Only leaves named by a schema error
 * are removed; unknown keys and valid siblings are untouched. This never throws on user data.
 */
export function validateSettingsValues(settings: Record<string, unknown>): SettingsValidationResult {
	const issues: SettingsValidationIssue[] = [];
	collectUnknownKeys(SettingsSchema, settings, "", issues);

	let errors: Array<{ instancePath?: string }> = [];
	try {
		errors = Value.Errors(SettingsSchema, settings) as Array<{ instancePath?: string }>;
	} catch {
		// Validation is best-effort on damaged user data; the file is left usable.
		return { settings, issues, pruned: [] };
	}

	const pointers = new Map<string, string[]>();
	for (const error of errors) {
		const pointer = error.instancePath ?? "";
		if (pointer === "" || pointers.has(pointer)) continue;
		pointers.set(pointer, parsePointer(pointer));
	}
	const deletions = [...pointers.values()].sort(compareDeletions);
	const deleted: string[][] = [];
	const pruned: string[] = [];
	for (const segments of deletions) {
		if (deleted.some((prefix) => isPrefix(prefix, segments))) continue;
		if (!deleteAtPointer(settings, segments)) continue;
		deleted.push(segments);
		pruned.push(segments.join("."));
	}
	for (const path of pruned) issues.push({ kind: "invalid-value", path });
	return { settings, issues, pruned };
}
