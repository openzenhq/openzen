import type { Static, TObject } from "typebox";
import type { Settings } from "./settings-schema.ts";

/** One feature-settings migration keyed by the global settings file version. */
export interface FeatureSettingsMigration {
	/** Global settings file version this migration starts at. */
	readonly from: number;
	/** Global settings file version this migration produces. Must be `from + 1`. */
	readonly to: number;
	/** Mutates the raw feature object in place. Throws to fail the load loudly. */
	migrate(raw: Record<string, unknown>): void;
}

export interface FeatureSettingsDefinition<TSchema extends TObject> {
	/** Must equal the feature id and the FEATURE_SETTINGS key. */
	readonly namespace: string;
	readonly schema: TSchema;
	/** Effective defaults when a stored value is absent. */
	readonly defaults: Static<TSchema>;
	/** Optional semantic validation beyond the TypeBox schema. */
	readonly validate?: (value: Static<TSchema>) => readonly string[];
	/** Contiguous migrations from global settings version 1. */
	readonly migrations: readonly FeatureSettingsMigration[];
}

export type FeatureSettingsWriteResult =
	| { kind: "saved" }
	| { kind: "conflict"; namespace: string }
	| { kind: "readonly"; reason: string }
	| { kind: "invalid"; issues: readonly string[] }
	| { kind: "failed"; message: string };

/** The structural subset the registry needs to resolve a definition and run its migrations. */
export interface FeatureSettingsDefinitionLike {
	readonly namespace: string;
	readonly schema: TObject;
	readonly migrations: readonly FeatureSettingsMigration[];
}

export type FeatureSettingsDefinitionMap = Readonly<Record<string, FeatureSettingsDefinitionLike>>;

const NAMESPACE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

let activeDefinitions: FeatureSettingsDefinitionMap = {};

/** Production registration from feature-settings-registry.ts. */
export function registerFeatureSettingsDefinitions(definitions: FeatureSettingsDefinitionMap): void {
	activeDefinitions = definitions;
}

/**
 * Test-only definitions seam: install the fixture definitions for one test, then restore the
 * previous (production) registry. No core module is mocked.
 */
export function setFeatureSettingsDefinitionsForTests(definitions: FeatureSettingsDefinitionMap): () => void {
	const previous = activeDefinitions;
	activeDefinitions = definitions;
	return () => {
		activeDefinitions = previous;
	};
}

function validateDefinition(definition: {
	readonly namespace: string;
	readonly migrations: readonly FeatureSettingsMigration[];
}): void {
	if (!NAMESPACE_PATTERN.test(definition.namespace)) {
		throw new Error(`Feature settings namespace "${definition.namespace}" must be a kebab-case feature id`);
	}
	let expectedFrom = 1;
	for (const migration of definition.migrations) {
		if (
			!Number.isInteger(migration.from) ||
			!Number.isInteger(migration.to) ||
			migration.from !== expectedFrom ||
			migration.to !== migration.from + 1
		) {
			throw new Error(
				`Feature settings migrations for "${definition.namespace}" must be contiguous from 1 and step by one version`,
			);
		}
		expectedFrom = migration.to;
	}
}

/** Define one feature's settings schema, defaults, validation, and migrations. */
export function defineFeatureSettings<TSchema extends TObject>(
	definition: FeatureSettingsDefinition<TSchema>,
): FeatureSettingsDefinition<TSchema> {
	validateDefinition(definition);
	return definition;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function registeredDefinition(definition: {
	readonly namespace: string;
	readonly schema: TObject;
}): FeatureSettingsDefinitionLike {
	const registered = activeDefinitions[definition.namespace];
	if (registered === undefined) {
		throw new Error(`Feature settings definition "${definition.namespace}" is not registered`);
	}
	if (registered.schema !== definition.schema) {
		throw new Error(`Feature settings definition "${definition.namespace}" does not match the registered schema`);
	}
	return registered;
}

/** Reject a definition that is not the registered one (programmer error). */
export function assertFeatureSettingsDefinition(definition: {
	readonly namespace: string;
	readonly schema: TObject;
}): void {
	registeredDefinition(definition);
}

function storedFeatureValue(settings: Settings, namespace: string): unknown {
	const features = settings.features;
	if (!isPlainObject(features)) return undefined;
	return features[namespace];
}

function mergeFeatureSettings<T>(defaults: T, stored: unknown): T {
	if (!isPlainObject(defaults)) {
		return structuredClone(stored === undefined ? defaults : (stored as T));
	}
	if (!isPlainObject(stored)) return structuredClone(defaults);
	const merged: Record<string, unknown> = { ...defaults };
	for (const [key, value] of Object.entries(stored)) {
		if (value === undefined) continue;
		const base = merged[key];
		merged[key] =
			isPlainObject(base) && isPlainObject(value) ? mergeFeatureSettings(base, value) : structuredClone(value);
	}
	return merged as T;
}

/**
 * Resolve the registered definition and return its effective value: stored values merged field
 * by field over defaults, with arrays replaced and a fresh object returned.
 */
export function getFeatureSettings<TSchema extends TObject>(
	settings: Settings,
	definition: FeatureSettingsDefinition<TSchema>,
): Static<TSchema> {
	const registered = registeredDefinition(definition);
	return mergeFeatureSettings(
		definition.defaults,
		storedFeatureValue(settings, registered.namespace),
	) as Static<TSchema>;
}

/**
 * Run every registered feature migration for the file's global settings version. Mutates
 * `settings.features` in place. Returns true when at least one migration ran.
 */
export function migrateFeatureSettings(settings: Record<string, unknown>, fromVersion: number): boolean {
	const features = settings.features;
	if (!isPlainObject(features)) return false;
	let migrated = false;
	for (const definition of Object.values(activeDefinitions)) {
		const raw = features[definition.namespace];
		if (raw === undefined || !isPlainObject(raw)) continue;
		let current = fromVersion;
		for (const migration of definition.migrations) {
			if (migration.from < current) continue;
			if (migration.from !== current) break;
			migration.migrate(raw);
			current = migration.to;
			migrated = true;
		}
	}
	return migrated;
}
