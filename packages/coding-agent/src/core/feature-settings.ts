import type { Static, TObject } from "typebox";
import type { Settings } from "./settings-schema.ts";

/** One feature-settings migration keyed by that feature's local schema version. */
export interface FeatureSettingsMigration {
	/** Feature-local version this migration starts at. */
	readonly from: number;
	/** Feature-local version this migration produces. Must be `from + 1`. */
	readonly to: number;
	/** Mutates the raw feature object in place. Throws to fail the load loudly. */
	migrate(raw: Record<string, unknown>): void;
}

export interface FeatureSettingsDefinition<TSchema extends TObject> {
	/** Must equal the feature id and the FEATURE_SETTINGS key. */
	readonly namespace: string;
	/** Current schema version written by this build. Must be >= 1. */
	readonly version: number;
	readonly schema: TSchema;
	/** Effective defaults when a stored value is absent. */
	readonly defaults: Static<TSchema>;
	/** Optional semantic validation beyond the TypeBox schema. */
	readonly validate?: (value: Static<TSchema>) => readonly string[];
	/** Contiguous feature-local migrations from version 1 that end at `version`. */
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
	readonly version: number;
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
	readonly version: number;
	readonly migrations: readonly FeatureSettingsMigration[];
}): void {
	if (!NAMESPACE_PATTERN.test(definition.namespace)) {
		throw new Error(`Feature settings namespace "${definition.namespace}" must be a kebab-case feature id`);
	}
	if (!Number.isInteger(definition.version) || definition.version < 1) {
		throw new Error(`Feature settings "${definition.namespace}" version must be a positive integer`);
	}
	let expectedFrom = 1;
	for (const migration of definition.migrations) {
		if (
			!Number.isInteger(migration.from) ||
			!Number.isInteger(migration.to) ||
			migration.from !== expectedFrom ||
			migration.to !== migration.from + 1 ||
			migration.to > definition.version
		) {
			throw new Error(
				`Feature settings migrations for "${definition.namespace}" must be contiguous from 1 and step by one version`,
			);
		}
		expectedFrom = migration.to;
	}
	if (expectedFrom !== definition.version) {
		throw new Error(
			`Feature settings migrations for "${definition.namespace}" must end at its version ${definition.version}`,
		);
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
	readonly version: number;
	readonly schema: TObject;
}): FeatureSettingsDefinitionLike {
	const registered = activeDefinitions[definition.namespace];
	if (registered === undefined) {
		throw new Error(`Feature settings definition "${definition.namespace}" is not registered`);
	}
	if (registered.schema !== definition.schema) {
		throw new Error(`Feature settings definition "${definition.namespace}" does not match the registered schema`);
	}
	if (registered.version !== definition.version) {
		throw new Error(`Feature settings definition "${definition.namespace}" does not match the registered version`);
	}
	return registered;
}

/** Reject a definition that is not the registered one (programmer error). */
export function assertFeatureSettingsDefinition(definition: {
	readonly namespace: string;
	readonly version: number;
	readonly schema: TObject;
}): void {
	registeredDefinition(definition);
}

interface FeatureSettingsContainer {
	readonly features?: unknown;
	readonly featureSettingsVersions?: unknown;
}

function storedFeatureValue(settings: FeatureSettingsContainer, namespace: string): unknown {
	const features = settings.features;
	if (!isPlainObject(features)) return undefined;
	return features[namespace];
}

function storedFeatureVersion(settings: FeatureSettingsContainer, namespace: string): number | undefined {
	const versions = settings.featureSettingsVersions;
	if (!isPlainObject(versions)) return undefined;
	const version = versions[namespace];
	return typeof version === "number" && Number.isInteger(version) && version >= 1 ? version : undefined;
}

/** True when a stored namespace was written by a newer build than this definition. */
export function hasNewerFeatureSettings(
	settings: FeatureSettingsContainer,
	namespace: string,
	version: number,
): boolean {
	if (storedFeatureValue(settings, namespace) === undefined) return false;
	const storedVersion = storedFeatureVersion(settings, namespace);
	return storedVersion !== undefined && storedVersion > version;
}

/** Registered namespaces in this settings object that this build must not migrate or rewrite. */
export function newerFeatureSettingsNamespaces(settings: FeatureSettingsContainer): readonly string[] {
	const namespaces: string[] = [];
	for (const definition of Object.values(activeDefinitions)) {
		if (hasNewerFeatureSettings(settings, definition.namespace, definition.version)) {
			namespaces.push(definition.namespace);
		}
	}
	return namespaces;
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
	// A newer build owns this value. Do not merge its shape into this build's defaults; the scope
	// is read-only, and callers see defaults until a build that understands the new version runs.
	if (hasNewerFeatureSettings(settings, registered.namespace, registered.version)) {
		return structuredClone(definition.defaults) as Static<TSchema>;
	}
	return mergeFeatureSettings(
		definition.defaults,
		storedFeatureValue(settings, registered.namespace),
	) as Static<TSchema>;
}

/**
 * Run every registered feature migration from its stored per-feature version to the definition's
 * current version. Mutates `settings.features` and `settings.featureSettingsVersions` in place.
 * The global settings file version does not participate. Returns true when a migration ran.
 */
export function migrateFeatureSettings(settings: Record<string, unknown>): boolean {
	const features = settings.features;
	if (!isPlainObject(features)) return false;
	// If any registered namespace belongs to a newer build, leave the whole object untouched.
	// The loader marks the scope read-only instead of partially migrating data it cannot own.
	if (newerFeatureSettingsNamespaces(settings).length > 0) return false;
	let migrated = false;
	for (const definition of Object.values(activeDefinitions)) {
		const raw = features[definition.namespace];
		if (raw === undefined || !isPlainObject(raw)) continue;
		const storedVersions = settings.featureSettingsVersions;
		const versions = isPlainObject(storedVersions) ? storedVersions : {};
		const storedVersion = versions[definition.namespace];
		const currentVersion =
			typeof storedVersion === "number" && Number.isInteger(storedVersion) && storedVersion >= 1 ? storedVersion : 1;
		// A value written by a newer build is left untouched; this build cannot migrate down.
		if (currentVersion > definition.version) continue;
		let current = currentVersion;
		for (const migration of definition.migrations) {
			if (migration.from < current) continue;
			if (migration.from !== current) break;
			migration.migrate(raw);
			current = migration.to;
			migrated = true;
		}
		if (current !== definition.version) {
			throw new Error(
				`Feature settings "${definition.namespace}" cannot migrate from version ${currentVersion} to ${definition.version}`,
			);
		}
		if (current !== currentVersion) {
			versions[definition.namespace] = definition.version;
			settings.featureSettingsVersions = versions;
		}
	}
	return migrated;
}
