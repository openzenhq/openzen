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
 * Walk fixed object schemas and report every key that the schema does not define. Record-map values
 * with a fixed object schema are scanned; array contents are user-defined and are not scanned.
 */
function collectUnknownKeys(
	schema: unknown,
	value: Record<string, unknown>,
	path: string,
	issues: SettingsValidationIssue[],
): void {
	if (isPlainObject(schema)) {
		const record = recordValueSchema(schema);
		if (record) {
			for (const [key, child] of Object.entries(value)) {
				if (isPlainObject(child)) collectUnknownKeys(record, child, joinPath(path, key), issues);
			}
			return;
		}
	}
	const shape = objectShape(schema);
	if (!shape) return;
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

function unionBranches(schema: JsonSchema): JsonSchema[] | undefined {
	for (const key of ["anyOf", "oneOf"]) {
		const branches = schema[key];
		if (!Array.isArray(branches)) continue;
		const shapes = branches.filter((branch): branch is JsonSchema => isPlainObject(branch));
		if (shapes.length > 0) return shapes;
	}
	return undefined;
}

/** The value schema of a `Type.Record` map, if this object schema is one. */
function recordValueSchema(schema: JsonSchema): JsonSchema | undefined {
	if (isPlainObject(schema.patternProperties)) {
		for (const value of Object.values(schema.patternProperties)) {
			if (isPlainObject(value)) return value;
		}
	}
	if (isPlainObject(schema.additionalProperties)) return schema.additionalProperties;
	return undefined;
}

function prune(path: string, remove: () => void, pruned: string[], issues: SettingsValidationIssue[]): void {
	if (path === "") return;
	remove();
	if (pruned.includes(path)) return;
	pruned.push(path);
	issues.push({ kind: "invalid-value", path });
}

/**
 * Walk the actual data path, pruning the smallest invalid known value. This deliberately does not
 * use JSON Pointer error paths: record-map keys such as `provider/modelId` contain slashes, and a
 * pointer cannot distinguish those separators from structural ones.
 */
function visitValue(
	schema: unknown,
	value: unknown,
	path: string,
	remove: () => void,
	pruned: string[],
	issues: SettingsValidationIssue[],
): void {
	if (!isPlainObject(schema)) return;
	const branches = unionBranches(schema);
	if (branches) {
		const match = branches.find((branch) => Value.Check(branch, value));
		if (!match) {
			prune(path, remove, pruned, issues);
			return;
		}
		visitValue(match, value, path, remove, pruned, issues);
		return;
	}

	if (Array.isArray(schema.allOf)) {
		if (!Value.Check(schema, value)) {
			prune(path, remove, pruned, issues);
			return;
		}
		if (isPlainObject(value)) {
			for (const branch of schema.allOf) {
				if (isPlainObject(branch)) visitValue(branch, value, path, remove, pruned, issues);
			}
		}
		return;
	}

	if (schema.type === "object") {
		if (!isPlainObject(value)) {
			prune(path, remove, pruned, issues);
			return;
		}
		const record = recordValueSchema(schema);
		if (record) {
			for (const [key, child] of Object.entries(value)) {
				visitValue(record, child, joinPath(path, key), () => delete value[key], pruned, issues);
			}
			return;
		}
		const properties = schema.properties;
		if (isPlainObject(properties)) {
			for (const [key, childSchema] of Object.entries(properties)) {
				if (!Object.hasOwn(value, key) || !isPlainObject(childSchema)) continue;
				visitValue(childSchema, value[key], joinPath(path, key), () => delete value[key], pruned, issues);
			}
			return;
		}
		// A schema with no declared shape cannot be pruned leaf by leaf; keep user keys and only
		// reject the value when the schema itself disagrees with it.
		if (!Value.Check(schema, value)) prune(path, remove, pruned, issues);
		return;
	}

	if (schema.type === "array") {
		if (!Array.isArray(value)) {
			prune(path, remove, pruned, issues);
			return;
		}
		const items = schema.items;
		if (isPlainObject(items)) {
			// Descending order keeps not-yet-visited indices stable when an invalid element is spliced.
			for (let index = value.length - 1; index >= 0; index--) {
				visitValue(
					items,
					value[index],
					joinPath(path, String(index)),
					() => value.splice(index, 1),
					pruned,
					issues,
				);
			}
			return;
		}
		if (!Value.Check(schema, value)) prune(path, remove, pruned, issues);
		return;
	}

	if (!Value.Check(schema, value)) prune(path, remove, pruned, issues);
}

/**
 * Validate known settings leaves against the runtime schema. Only the smallest invalid known value
 * is removed; unknown keys and valid siblings are untouched. This never throws on user data.
 */
export function validateSettingsValues(
	settings: Record<string, unknown>,
	schema: unknown = SettingsSchema,
): SettingsValidationResult {
	const issues: SettingsValidationIssue[] = [];
	collectUnknownKeys(schema, settings, "", issues);
	const pruned: string[] = [];
	try {
		visitValue(schema, settings, "", () => {}, pruned, issues);
	} catch {
		// Validation is best-effort on damaged user data; the file is left usable.
	}
	return { settings, issues, pruned };
}
