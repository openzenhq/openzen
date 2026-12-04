import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import type { ReadonlySessionManager } from "./session-manager.ts";

/** One stored-data migration for a feature custom entry. Absent schemaVersion is version 0. */
export interface FeatureSessionEntryMigration {
	/** Stored version this migration starts at. */
	readonly from: number;
	/** Stored version this migration produces. */
	readonly to: number;
	migrate(data: unknown): unknown;
}

/** A typed custom entry owned by a feature. Core types use the `core.` prefix. */
// biome-ignore lint/correctness/noUnusedVariables: T is the entry's data type, carried by read/append signatures.
export interface FeatureSessionEntry<T = unknown> {
	/** Namespaced `"<feature-id>.<entry-name>"`, for example `"task.run"`. */
	readonly customType: string;
	/** Current version written by this build. Must be >= 1. */
	readonly version: number;
	readonly schema: TSchema;
	/** Contiguous migrations starting at 0. A first version of 1 may omit the 0 -> 1 step. */
	readonly migrations: readonly FeatureSessionEntryMigration[];
}

export interface FeatureSessionEntryIssue {
	readonly entryId: string;
	readonly customType: string;
	readonly reason: "schema" | "migration" | "version";
	readonly message: string;
}

export interface StoredFeatureSessionEntry<T = unknown> {
	readonly entryId: string;
	readonly parentId: string | null;
	readonly timestamp: string;
	readonly customType: string;
	readonly schemaVersion: number;
	readonly data: T;
}

export interface FeatureSessionReadResult<T = unknown> {
	readonly entries: readonly StoredFeatureSessionEntry<T>[];
	readonly issues: readonly FeatureSessionEntryIssue[];
}

const CUSTOM_TYPE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/;

/** One definition of a feature customType, shared by the registry and append validation. */
export function isFeatureSessionEntryType(customType: string): boolean {
	return CUSTOM_TYPE_PATTERN.test(customType);
}

/** The structural subset the registry needs to check facade use against the registered definition. */
export interface FeatureSessionEntryLike {
	readonly customType: string;
	readonly version: number;
	readonly schema: TSchema;
}

export type FeatureSessionEntryDefinitionMap = Readonly<Record<string, FeatureSessionEntryLike>>;

let activeEntryDefinitions: FeatureSessionEntryDefinitionMap = {};

/** Production registration from feature-session-entries-registry.ts. */
export function registerFeatureSessionEntryDefinitions(definitions: FeatureSessionEntryDefinitionMap): void {
	activeEntryDefinitions = definitions;
}

/**
 * Test-only definitions seam: install the production plus fixture entry definitions for one test,
 * then restore the previous registry. No core module is mocked.
 */
export function setFeatureSessionEntryDefinitionsForTests(definitions: FeatureSessionEntryDefinitionMap): () => void {
	const previous = activeEntryDefinitions;
	activeEntryDefinitions = definitions;
	return () => {
		activeEntryDefinitions = previous;
	};
}

/** Reject a definition that is not the registered one (programmer error) at typed-entry call sites. */
export function assertFeatureSessionEntryDefinition(definition: FeatureSessionEntryLike): void {
	const registered = activeEntryDefinitions[definition.customType];
	if (registered === undefined) {
		throw new Error(`Feature session entry "${definition.customType}" is not registered`);
	}
	if (registered.schema !== definition.schema) {
		throw new Error(`Feature session entry "${definition.customType}" does not match the registered schema`);
	}
	if (registered.version !== definition.version) {
		throw new Error(`Feature session entry "${definition.customType}" does not match the registered version`);
	}
}

function validateDefinition(definition: {
	readonly customType: string;
	readonly version: number;
	readonly migrations: readonly FeatureSessionEntryMigration[];
}): void {
	if (!isFeatureSessionEntryType(definition.customType)) {
		throw new Error(
			`Feature session entry customType "${definition.customType}" must be "<feature-id>.<entry-name>" in kebab-case`,
		);
	}
	if (!Number.isInteger(definition.version) || definition.version < 1) {
		throw new Error(`Feature session entry "${definition.customType}" version must be a positive integer`);
	}
	let expectedFrom = 0;
	for (const migration of definition.migrations) {
		if (
			!Number.isInteger(migration.from) ||
			!Number.isInteger(migration.to) ||
			migration.from !== expectedFrom ||
			migration.to !== migration.from + 1 ||
			migration.to > definition.version
		) {
			throw new Error(
				`Feature session entry "${definition.customType}" migrations must be contiguous from 0 and end at or before version ${definition.version}`,
			);
		}
		expectedFrom = migration.to;
	}
}

/** Define a typed custom entry and validate its version/migration chain. */
export function defineFeatureSessionEntry<TSchemaValue extends TSchema>(definition: {
	readonly customType: string;
	readonly version: number;
	readonly schema: TSchemaValue;
	readonly migrations: readonly FeatureSessionEntryMigration[];
}): FeatureSessionEntry<Static<TSchemaValue>> {
	validateDefinition(definition);
	return definition as FeatureSessionEntry<Static<TSchemaValue>>;
}

function issue(
	entryId: string,
	customType: string,
	reason: FeatureSessionEntryIssue["reason"],
	message: string,
): FeatureSessionEntryIssue {
	return { entryId, customType, reason, message };
}

/**
 * Read one feature's typed entries from the active branch, oldest first. Damaged entries are
 * reported as issues and skipped; this never throws for stored data.
 */
export function readFeatureSessionEntries<T>(
	manager: ReadonlySessionManager,
	definition: FeatureSessionEntry<T>,
	options?: { leafId?: string },
): FeatureSessionReadResult<T> {
	const entries: StoredFeatureSessionEntry<T>[] = [];
	const issues: FeatureSessionEntryIssue[] = [];

	for (const entry of manager.getBranch(options?.leafId)) {
		if (entry.type !== "custom" || entry.customType !== definition.customType) continue;

		const storedVersion = entry.schemaVersion;
		if (
			storedVersion !== undefined &&
			(typeof storedVersion !== "number" || !Number.isInteger(storedVersion) || storedVersion < 0)
		) {
			issues.push(
				issue(entry.id, definition.customType, "version", "stored schema version is not a positive integer"),
			);
			continue;
		}
		const rawVersion = storedVersion ?? 0;
		if (rawVersion > definition.version) {
			issues.push(
				issue(
					entry.id,
					definition.customType,
					"version",
					`stored schema version ${rawVersion} is newer than supported version ${definition.version}`,
				),
			);
			continue;
		}

		let data: unknown = entry.data;
		let effectiveVersion = rawVersion;
		let skipped = false;
		while (effectiveVersion < definition.version) {
			const migration = definition.migrations.find((candidate) => candidate.from === effectiveVersion);
			if (!migration) {
				// A first version of 1 may omit the 0 -> 1 migration when the stored shape already matches.
				if (effectiveVersion === 0 && definition.version === 1 && Value.Check(definition.schema, data)) {
					effectiveVersion = 1;
					break;
				}
				issues.push(
					issue(
						entry.id,
						definition.customType,
						"migration",
						`no migration from stored version ${effectiveVersion}`,
					),
				);
				skipped = true;
				break;
			}
			try {
				data = migration.migrate(data);
			} catch (error) {
				issues.push(
					issue(
						entry.id,
						definition.customType,
						"migration",
						`migration ${migration.from} -> ${migration.to} failed: ${
							error instanceof Error ? error.message : String(error)
						}`,
					),
				);
				skipped = true;
				break;
			}
			effectiveVersion = migration.to;
		}
		if (skipped) continue;

		if (!Value.Check(definition.schema, data)) {
			issues.push(issue(entry.id, definition.customType, "schema", "stored data does not match the entry schema"));
			continue;
		}

		entries.push({
			entryId: entry.id,
			parentId: entry.parentId,
			timestamp: entry.timestamp,
			customType: definition.customType,
			schemaVersion: effectiveVersion,
			data: data as T,
		});
	}

	return { entries, issues };
}

const JobStatusSchema = Type.Union([
	Type.Literal("queued"),
	Type.Literal("running"),
	Type.Literal("completed"),
	Type.Literal("failed"),
	Type.Literal("cancelled"),
	Type.Literal("lost"),
]);

/**
 * Core-owned job lifecycle record. The job registry appends a queued record, coalesced running
 * updates, and one final record per job.
 */
export const CORE_JOB_ENTRY = defineFeatureSessionEntry({
	customType: "core.job",
	version: 1,
	schema: Type.Object({
		id: Type.String(),
		kind: Type.String(),
		label: Type.String(),
		parentToolCallId: Type.Optional(Type.String()),
		startedAt: Type.Number(),
		endedAt: Type.Optional(Type.Number()),
		status: JobStatusSchema,
		resultSummary: Type.Optional(Type.String()),
	}),
	migrations: [],
});
