import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
	isIdentifier,
	isMethodDeclaration,
	isPropertyAccessExpression,
	isStringLiteral,
} from "typescript/unstable/ast/is";
import { collectIdentityViolations } from "./coding-agent-identity.mjs";
import { compareBaseline, loadBaseline } from "./lib/baseline.mjs";
import { collectEnvAccesses, collectPackageSourceFiles, forEachNode, openSourceProgram } from "./lib/ts-scan.mjs";

const ANNOTATION_KEYS = new Set([
	"$comment",
	"default",
	"deprecated",
	"description",
	"examples",
	"readOnly",
	"title",
	"writeOnly",
]);

const SETTINGS_SCHEMA_PATH = ["packages", "coding-agent", "schemas", "settings.schema.json"];
const SETTINGS_BASELINE_PATH = ["scripts", "foundation", "settings-keys.json"];
const SETTINGS_RETIREMENTS_PATH = ["scripts", "foundation", "settings-retirements.json"];
const SETTINGS_MANAGER_PATH = ["packages", "coding-agent", "src", "core", "settings-manager.ts"];
const SESSION_BASELINE_PATH = ["scripts", "foundation", "session-entries.json"];
const SESSION_REGISTRY_PATH = ["packages", "coding-agent", "src", "core", "session-versions.ts"];
const FEATURE_SESSION_REGISTRY_PATH = [
	"packages",
	"coding-agent",
	"src",
	"core",
	"feature-session-entries-registry.ts",
];
const FEATURE_SESSION_BASELINE_PATH = ["scripts", "foundation", "feature-session-entries.json"];
const FEATURE_SETTINGS_REGISTRY_PATH = [
	"packages",
	"coding-agent",
	"src",
	"core",
	"feature-settings-registry.ts",
];
const ENV_ALLOWLIST_PATH = ["scripts", "foundation", "env-allowlist.json"];
const IDENTITY_BASELINE_PATH = ["scripts", "foundation", "identity-baseline.json"];
const TOOL_REGISTRY_PATH = ["packages", "coding-agent", "src", "core", "tools", "builtin-tools.ts"];

function compareText(left, right) {
	if (left < right) return -1;
	if (left > right) return 1;
	return 0;
}

function resolveLocalRef(ref, rootSchema) {
	if (typeof ref !== "string") return undefined;
	const match = /^#\/\$defs\/([^/]+)$/.exec(ref);
	if (!match) return undefined;
	const name = match[1].replaceAll("~1", "/").replaceAll("~0", "~");
	const target = rootSchema?.$defs?.[name];
	return target && typeof target === "object" ? target : undefined;
}

function normalizeNode(node, rootSchema, refStack) {
	if (node === null || typeof node !== "object") return node;
	if (Array.isArray(node)) return node.map((value) => normalizeNode(value, rootSchema, refStack));

	const normalized = {};
	for (const key of Object.keys(node).sort()) {
		if (ANNOTATION_KEYS.has(key)) continue;
		const value = node[key];
		if (key === "$ref") {
			const target = resolveLocalRef(value, rootSchema);
			if (target && !refStack.has(value)) {
				const nextStack = new Set(refStack);
				nextStack.add(value);
				normalized.$ref = normalizeNode(target, rootSchema, nextStack);
			} else {
				normalized.$ref = value;
			}
			continue;
		}
		if (key === "required" && Array.isArray(value)) {
			normalized.required = [...value].sort();
			continue;
		}
		if ((key === "anyOf" || key === "oneOf" || key === "allOf") && Array.isArray(value)) {
			// Locale-aware comparison can order the same branches differently across hosts.
			normalized[key] = value
				.map((branch) => {
					const normalizedBranch = normalizeNode(branch, rootSchema, refStack);
					return { normalizedBranch, sortKey: JSON.stringify(normalizedBranch) };
				})
				.sort((left, right) => compareText(left.sortKey, right.sortKey))
				.map(({ normalizedBranch }) => normalizedBranch);
			continue;
		}
		normalized[key] = normalizeNode(value, rootSchema, refStack);
	}
	return normalized;
}

/** Stable shape hash: annotations are ignored, local refs are resolved, union branches are order-insensitive. */
export function hashSchemaShape({ required, hasDefault, node }, rootSchema) {
	const payload = JSON.stringify({
		required: required === true,
		hasDefault: hasDefault === true,
		node: normalizeNode(node, rootSchema, new Set()),
	});
	return `sha256:${createHash("sha256").update(payload).digest("hex")}`;
}

function nodeHasDefault(node, rootSchema, seen = new Set()) {
	if (node === null || typeof node !== "object" || Array.isArray(node)) return false;
	if (Object.hasOwn(node, "default")) return true;
	const target = resolveLocalRef(node.$ref, rootSchema);
	if (!target || seen.has(node.$ref)) return false;
	seen.add(node.$ref);
	return nodeHasDefault(target, rootSchema, seen);
}

function resolveDescentNode(node, rootSchema) {
	let current = node;
	const seen = new Set();
	while (current !== null && typeof current === "object" && !Array.isArray(current)) {
		if (current.properties !== null && typeof current.properties === "object" && !Array.isArray(current.properties)) {
			return current;
		}
		if (typeof current.$ref !== "string" || seen.has(current.$ref)) return undefined;
		seen.add(current.$ref);
		current = resolveLocalRef(current.$ref, rootSchema);
	}
	return undefined;
}

/** Collect every settings key by always walking `properties`; record boundaries stop descent. */
export function collectSettingsKeys(schema) {
	const keys = new Map();
	function walk(node, prefix) {
		const shape = resolveDescentNode(node, schema);
		if (!shape || Object.hasOwn(shape, "patternProperties")) return;
		const properties = shape.properties;
		const requiredNames = new Set(Array.isArray(shape.required) ? shape.required : []);
		for (const name of Object.keys(properties)) {
			if (prefix === "" && name === "$schema") continue;
			const child = properties[name];
			if (child === null || typeof child !== "object" || Array.isArray(child)) continue;
			const key = prefix === "" ? name : `${prefix}.${name}`;
			const required = requiredNames.has(name);
			const hasDefault = nodeHasDefault(child, schema);
			// Feature namespaces are tracked as their own keys. Hash only the fixed `features`
			// container shape so adding the first namespace does not look like a container type
			// change that --accept-new cannot clear.
			const hashNode = prefix === "" && name === "features" ? { ...child, properties: {} } : child;
			keys.set(key, {
				shapeHash: hashSchemaShape({ required, hasDefault, node: hashNode }, schema),
				required,
				hasDefault,
			});
			walk(child, key);
		}
	}
	walk(schema, "");
	return keys;
}

function retirementMatches(from, key) {
	if (from.endsWith(".*")) return key.startsWith(`${from.slice(0, -2)}.`);
	return key === from;
}

function retirementLastSegment(from) {
	return from.replace(/\.\*$/, "").split(".").pop();
}

function validateRetirements({ retirements, liveKeys, migrationNames }) {
	const problems = [];
	for (const retirement of retirements.entries ?? []) {
		if (!migrationNames || !migrationNames.has(retirementLastSegment(retirement.from))) {
			problems.push({ kind: "retirement-unhandled", detail: retirement.from });
		}
		if (retirement.to !== null && !liveKeys.has(retirement.to)) {
			problems.push({ kind: "retirement-target-missing", detail: retirement.to });
		}
	}
	return problems;
}

/** Check the live settings schema against the reviewed snapshot and retirement list. */
export function checkSettingsMigrations({ schema, baseline, retirements, migrationNames }) {
	const live = collectSettingsKeys(schema);
	const problems = [];
	if (!migrationNames) problems.push({ kind: "migration-method-missing", detail: "migrateSettings" });

	for (const [key, entry] of live) {
		const prior = baseline?.keys?.[key];
		if (!prior) {
			problems.push({
				kind: entry.required && !entry.hasDefault ? "setting-new-required" : "setting-new",
				detail: key,
			});
			continue;
		}
		if (prior.shapeHash !== entry.shapeHash) {
			const covered = (retirements.entries ?? []).some(
				(retirement) => retirement.typeChange === true && retirementMatches(retirement.from, key),
			);
			if (!covered) problems.push({ kind: "setting-type-changed", detail: key });
		}
	}

	for (const key of Object.keys(baseline?.keys ?? {})) {
		if (live.has(key)) continue;
		const covered = (retirements.entries ?? []).some((retirement) => retirementMatches(retirement.from, key));
		if (!covered) problems.push({ kind: "setting-removed", detail: key });
	}

	problems.push(...validateRetirements({ retirements, liveKeys: live, migrationNames }));
	return problems;
}

/** Produce the next snapshot; nothing is written unless `blocked` is empty. */
export function updateSettingsSnapshot({ schema, snapshot, retirements, migrationNames, acceptNew, reason }) {
	const live = collectSettingsKeys(schema);
	const blocked = [];
	if (!migrationNames) blocked.push({ kind: "migration-method-missing", detail: "migrateSettings" });
	blocked.push(...validateRetirements({ retirements, liveKeys: live, migrationNames }));

	const priorKeys = snapshot?.keys ?? {};
	const nextKeys = {};
	const acceptedReason = acceptNew && typeof reason === "string" && reason.trim().length > 0 ? reason : "";
	for (const [key, entry] of live) {
		const prior = priorKeys[key];
		if (prior) {
			if (prior.shapeHash !== entry.shapeHash) {
				const covered = (retirements.entries ?? []).some(
					(retirement) => retirement.typeChange === true && retirementMatches(retirement.from, key),
				);
				if (!covered) {
					blocked.push({ kind: "setting-type-changed", detail: key });
					continue;
				}
			}
			nextKeys[key] = {
				shapeHash: entry.shapeHash,
				required: entry.required,
				hasDefault: entry.hasDefault,
				...(prior.reason === undefined ? {} : { reason: prior.reason }),
			};
			continue;
		}
		if (entry.required && !entry.hasDefault) {
			blocked.push({ kind: "setting-new-required", detail: key });
			continue;
		}
		if (acceptedReason === "") {
			blocked.push({ kind: "setting-new", detail: key });
			continue;
		}
		nextKeys[key] = {
			shapeHash: entry.shapeHash,
			required: entry.required,
			hasDefault: entry.hasDefault,
			reason: acceptedReason,
		};
	}

	for (const key of Object.keys(priorKeys)) {
		if (live.has(key)) continue;
		const covered = (retirements.entries ?? []).some((retirement) => retirementMatches(retirement.from, key));
		if (!covered) blocked.push({ kind: "setting-removed", detail: key });
	}

	const sortedKeys = {};
	for (const key of Object.keys(nextKeys).sort()) sortedKeys[key] = nextKeys[key];
	return { snapshot: { version: 1, keys: sortedKeys }, blocked };
}

function isValidSessionVersion(version, currentVersion) {
	return Number.isInteger(version) && version >= 1 && version <= currentVersion;
}

function validateSessionSnapshot(snapshot) {
	if (snapshot.version !== 1) {
		return { kind: "session-entry-version-invalid", detail: "snapshot version must be 1" };
	}
	if (!Number.isInteger(snapshot.currentVersion) || snapshot.currentVersion < 1) {
		return { kind: "session-entry-version-invalid", detail: "snapshot currentVersion must be a positive integer" };
	}
	if (snapshot.entries === null || typeof snapshot.entries !== "object" || Array.isArray(snapshot.entries)) {
		return { kind: "session-entry-version-invalid", detail: "snapshot entries must be an object" };
	}
	for (const [tag, entry] of Object.entries(snapshot.entries)) {
		if (
			entry === null ||
			typeof entry !== "object" ||
			Array.isArray(entry) ||
			!Number.isInteger(entry.version) ||
			entry.version < 1
		) {
			return { kind: "session-entry-version-invalid", detail: `snapshot entry ${tag} must have a positive integer version` };
		}
	}
	return null;
}

/** Check that every session entry tag is registered at a version compatible with the current format. */
export function checkSessionEntryVersions({ currentVersion, introduced, snapshot }) {
	if (snapshot) {
		const shapeProblem = validateSessionSnapshot(snapshot);
		if (shapeProblem) return [shapeProblem];
	}
	const problems = [];
	const entries = snapshot?.entries ?? {};
	for (const [tag, version] of Object.entries(introduced)) {
		if (!isValidSessionVersion(version, currentVersion)) {
			problems.push({ kind: "session-entry-version-invalid", detail: `${tag}@${version}` });
		}
	}
	if (snapshot && currentVersion < snapshot.currentVersion) {
		problems.push({
			kind: "session-entry-version-invalid",
			detail: `currentVersion ${currentVersion} < ${snapshot.currentVersion}`,
		});
	}
	for (const tag of Object.keys(entries)) {
		if (!Object.hasOwn(introduced, tag)) {
			problems.push({ kind: "session-entry-removed", detail: tag });
		} else if (entries[tag].version !== introduced[tag]) {
			problems.push({ kind: "session-entry-version-changed", detail: tag });
		}
	}
	for (const [tag, version] of Object.entries(introduced)) {
		if (Object.hasOwn(entries, tag) || !isValidSessionVersion(version, currentVersion)) continue;
		if (!snapshot) {
			problems.push({ kind: "session-entry-unrecorded", detail: `${tag}@${version}` });
			continue;
		}
		if (version !== currentVersion || currentVersion <= snapshot.currentVersion) {
			problems.push({ kind: "session-entry-needs-bump", detail: `${tag}@${version}` });
			continue;
		}
		problems.push({ kind: "session-entry-unrecorded", detail: `${tag}@${version}` });
	}
	return problems;
}

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
	return typeof value === "string" && value.trim().length > 0;
}

function migrationName(migration) {
	const name = migration?.migrate?.name;
	// An inline arrow assigned to `migrate` also reports the inferred name "migrate"; that is not
	// the descriptive named function the baseline guard requires.
	return typeof name === "string" && name.length > 0 && name !== "migrate" ? name : undefined;
}

function featureOfCustomType(customType) {
	return customType.split(".")[0] ?? "";
}

function validateFeatureEntryDefinition(customType, definition, problems) {
	if (!isPlainObject(definition)) {
		problems.push({ kind: "feature-entry-definition-invalid", detail: customType });
		return undefined;
	}
	if (definition.customType !== customType) {
		problems.push({ kind: "feature-entry-definition-invalid", detail: `${customType}: customType mismatch` });
	}
	if (!Number.isInteger(definition.version) || definition.version < 1) {
		problems.push({ kind: "feature-entry-definition-invalid", detail: `${customType}: version` });
		return undefined;
	}
	if (!Array.isArray(definition.migrations)) {
		problems.push({ kind: "feature-entry-definition-invalid", detail: `${customType}: migrations` });
		return undefined;
	}
	let expectedFrom = 0;
	for (const migration of definition.migrations) {
		if (
			!isPlainObject(migration) ||
			!Number.isInteger(migration.from) ||
			!Number.isInteger(migration.to) ||
			migration.from !== expectedFrom ||
			migration.to !== migration.from + 1 ||
			migration.to > definition.version
		) {
			problems.push({ kind: "feature-entry-definition-invalid", detail: `${customType}: migration chain` });
			return undefined;
		}
		if (migrationName(migration) === undefined) {
			problems.push({
				kind: "feature-migration-unnamed",
				detail: `${customType}:${migration.from}->${migration.to}`,
			});
		}
		expectedFrom = migration.to;
	}
	return definition;
}

/** Collect named feature-settings migrations; unnamed or mismatched definitions are review problems. */
export function collectFeatureSettingsMigrationNames(definitions) {
	const names = new Set();
	const problems = [];
	for (const [namespace, definition] of Object.entries(definitions ?? {})) {
		if (!isPlainObject(definition)) {
			problems.push({ kind: "feature-settings-definition-invalid", detail: namespace });
			continue;
		}
		if (definition.namespace !== namespace) {
			problems.push({
				kind: "feature-settings-definition-invalid",
				detail: `${namespace}: namespace mismatch`,
			});
		}
		if (!Array.isArray(definition.migrations)) {
			problems.push({ kind: "feature-settings-definition-invalid", detail: `${namespace}: migrations` });
			continue;
		}
		for (const migration of definition.migrations) {
			if (!isPlainObject(migration)) {
				problems.push({ kind: "feature-settings-definition-invalid", detail: `${namespace}: migration` });
				continue;
			}
			const name = migrationName(migration);
			if (name === undefined) {
				problems.push({
					kind: "feature-migration-unnamed",
					detail: `${namespace}:${String(migration.from)}->${String(migration.to)}`,
				});
			} else {
				names.add(name);
			}
		}
	}
	return { names, problems };
}

/** Collect named feature migration functions; unnamed migrations are a review problem. */
export function collectFeatureMigrationNames(definitions) {
	const names = new Set();
	const problems = [];
	for (const [customType, definition] of Object.entries(definitions ?? {})) {
		const valid = validateFeatureEntryDefinition(customType, definition, problems);
		if (!valid) continue;
		for (const migration of valid.migrations) {
			const name = migrationName(migration);
			if (name !== undefined) names.add(name);
		}
	}
	return { names, problems };
}

function validateFeatureEntrySnapshot(snapshot) {
	if (!isPlainObject(snapshot) || snapshot.version !== 1) {
		return [{ kind: "feature-entry-baseline-invalid", detail: "snapshot version must be 1" }];
	}
	if (!isPlainObject(snapshot.entries)) {
		return [{ kind: "feature-entry-baseline-invalid", detail: "snapshot entries must be an object" }];
	}
	const problems = [];
	for (const [customType, entry] of Object.entries(snapshot.entries)) {
		if (
			!isPlainObject(entry) ||
			!Number.isInteger(entry.version) ||
			entry.version < 1 ||
			!isNonEmptyString(entry.feature) ||
			!isNonEmptyString(entry.reason)
		) {
			problems.push({ kind: "feature-entry-baseline-invalid", detail: customType });
		}
	}
	const retired = snapshot.retired ?? [];
	if (!Array.isArray(retired)) {
		problems.push({ kind: "feature-entry-baseline-invalid", detail: "retired must be an array" });
	} else {
		for (const row of retired) {
			if (!isPlainObject(row) || !isNonEmptyString(row.customType) || !isNonEmptyString(row.reason)) {
				problems.push({ kind: "feature-entry-baseline-invalid", detail: "retired row" });
			}
		}
	}
	return problems;
}

/** Check the live typed-entry registry against its reviewed snapshot. */
export function checkFeatureSessionEntries({ definitions, snapshot }) {
	const problems = [];
	const { problems: definitionProblems } = collectFeatureMigrationNames(definitions);
	problems.push(...definitionProblems);

	if (snapshot !== undefined) {
		problems.push(...validateFeatureEntrySnapshot(snapshot));
	} else if (Object.keys(definitions ?? {}).length > 0) {
		problems.push({ kind: "feature-entry-baseline-missing", detail: "feature-session-entries.json" });
	}

	const entries = isPlainObject(snapshot?.entries) ? snapshot.entries : {};
	const retired = new Set(
		(Array.isArray(snapshot?.retired) ? snapshot.retired : [])
			.filter((row) => isPlainObject(row) && isNonEmptyString(row.customType))
			.map((row) => row.customType),
	);

	for (const [customType, definition] of Object.entries(definitions ?? {})) {
		if (!isPlainObject(definition) || !Number.isInteger(definition.version)) continue;
		const recorded = entries[customType];
		if (recorded === undefined) {
			problems.push({ kind: "feature-entry-new", detail: customType });
			continue;
		}
		if (isPlainObject(recorded) && recorded.version !== definition.version) {
			problems.push({
				kind: "feature-entry-version-changed",
				detail: `${customType}: ${String(recorded.version)} -> ${definition.version}`,
			});
			const migrated = (definition.migrations ?? []).some(
				(migration) =>
					isPlainObject(migration) &&
					migration.to === definition.version &&
					migrationName(migration) !== undefined,
			);
			if (!migrated) {
				problems.push({
					kind: "feature-entry-migration-missing",
					detail: `${customType}@${definition.version}`,
				});
			}
		}
	}

	for (const customType of Object.keys(entries)) {
		if (Object.hasOwn(definitions ?? {}, customType)) continue;
		if (!retired.has(customType)) {
			problems.push({ kind: "feature-entry-removed", detail: customType });
		}
	}
	for (const customType of retired) {
		if (Object.hasOwn(definitions ?? {}, customType)) {
			problems.push({ kind: "feature-entry-retired-live", detail: customType });
		}
	}
	return problems;
}

/** Produce the next feature session-entry snapshot; nothing is written unless `blocked` is empty. */
export function updateFeatureEntrySnapshot({ definitions, snapshot, acceptNew, reason }) {
	const blocked = [];
	const { problems: definitionProblems } = collectFeatureMigrationNames(definitions);
	blocked.push(...definitionProblems);

	const snapshotProblems = snapshot === undefined ? [] : validateFeatureEntrySnapshot(snapshot);
	if (snapshotProblems.length > 0) {
		return { snapshot: null, blocked: [...blocked, ...snapshotProblems] };
	}

	const acceptedReason = acceptNew && isNonEmptyString(reason) ? reason : "";
	const entries = {};
	const priorEntries = isPlainObject(snapshot?.entries) ? snapshot.entries : {};
	const retired = new Set(
		(Array.isArray(snapshot?.retired) ? snapshot.retired : [])
			.filter((row) => isPlainObject(row) && isNonEmptyString(row.customType))
			.map((row) => row.customType),
	);

	for (const [customType, definition] of Object.entries(definitions ?? {})) {
		if (!isPlainObject(definition) || !Number.isInteger(definition.version)) continue;
		if (retired.has(customType)) {
			blocked.push({ kind: "feature-entry-retired-live", detail: customType });
			continue;
		}
		const recorded = priorEntries[customType];
		if (isPlainObject(recorded) && recorded.version === definition.version) {
			entries[customType] = {
				version: definition.version,
				feature: isNonEmptyString(recorded.feature) ? recorded.feature : featureOfCustomType(customType),
				reason: recorded.reason,
			};
			continue;
		}
		if (isPlainObject(recorded) && recorded.version !== definition.version) {
			const migrated = (definition.migrations ?? []).some(
				(migration) =>
					isPlainObject(migration) &&
					migration.to === definition.version &&
					migrationName(migration) !== undefined,
			);
			if (!migrated) {
				blocked.push({
					kind: "feature-entry-migration-missing",
					detail: `${customType}@${definition.version}`,
				});
				continue;
			}
			if (acceptedReason === "") {
				blocked.push({
					kind: "feature-entry-version-changed",
					detail: `${customType}: ${String(recorded.version)} -> ${definition.version}`,
				});
				continue;
			}
			entries[customType] = {
				version: definition.version,
				feature: featureOfCustomType(customType),
				reason: acceptedReason,
			};
			continue;
		}
		if (acceptedReason === "") {
			blocked.push({ kind: "feature-entry-new", detail: customType });
			continue;
		}
		entries[customType] = {
			version: definition.version,
			feature: featureOfCustomType(customType),
			reason: acceptedReason,
		};
	}

	for (const customType of Object.keys(priorEntries)) {
		if (Object.hasOwn(definitions ?? {}, customType)) continue;
		if (!retired.has(customType)) {
			blocked.push({ kind: "feature-entry-removed", detail: customType });
		}
	}

	const sortedEntries = {};
	for (const customType of Object.keys(entries).sort()) sortedEntries[customType] = entries[customType];
	return {
		snapshot: { version: 1, entries: sortedEntries, retired: Array.isArray(snapshot?.retired) ? snapshot.retired : [] },
		blocked,
	};
}

/** Produce the next session snapshot; nothing is written unless `blocked` is empty. */
export function updateSessionSnapshot({ currentVersion, introduced, snapshot, acceptNew, reason }) {
	const blocked = [];
	const acceptedReason = acceptNew && typeof reason === "string" && reason.trim().length > 0 ? reason : "";
	const entries = {};

	if (snapshot) {
		const shapeProblem = validateSessionSnapshot(snapshot);
		if (shapeProblem) return { snapshot: null, blocked: [shapeProblem] };
	}

	if (!snapshot) {
		for (const [tag, version] of Object.entries(introduced)) {
			if (!isValidSessionVersion(version, currentVersion)) {
				blocked.push({ kind: "session-entry-version-invalid", detail: `${tag}@${version}` });
				continue;
			}
			if (acceptedReason === "") {
				blocked.push({ kind: "session-entry-unrecorded", detail: `${tag}@${version}` });
				continue;
			}
			entries[tag] = { version, reason: acceptedReason };
		}
	} else {
		if (currentVersion < snapshot.currentVersion) {
			blocked.push({
				kind: "session-entry-version-invalid",
				detail: `currentVersion ${currentVersion} < ${snapshot.currentVersion}`,
			});
		}
		for (const tag of Object.keys(snapshot.entries)) {
			if (!Object.hasOwn(introduced, tag)) {
				blocked.push({ kind: "session-entry-removed", detail: tag });
			} else if (snapshot.entries[tag].version !== introduced[tag]) {
				blocked.push({ kind: "session-entry-version-changed", detail: tag });
			}
		}
		for (const [tag, version] of Object.entries(introduced)) {
			if (Object.hasOwn(snapshot.entries, tag)) {
				entries[tag] = { ...snapshot.entries[tag] };
				continue;
			}
			if (!isValidSessionVersion(version, currentVersion)) {
				blocked.push({ kind: "session-entry-version-invalid", detail: `${tag}@${version}` });
				continue;
			}
			if (version !== currentVersion || currentVersion <= snapshot.currentVersion) {
				blocked.push({ kind: "session-entry-needs-bump", detail: `${tag}@${version}` });
				continue;
			}
			if (acceptedReason === "") {
				blocked.push({ kind: "session-entry-unrecorded", detail: `${tag}@${version}` });
				continue;
			}
			entries[tag] = { version, reason: acceptedReason };
		}
	}

	const sortedEntries = {};
	for (const tag of Object.keys(entries).sort()) sortedEntries[tag] = entries[tag];
	return { snapshot: { version: 1, currentVersion, entries: sortedEntries }, blocked };
}

/** The allowlist is reviewed data: every entry must be justified and unambiguous. */
export function checkEnvAllowlist(allowlist) {
	const problems = [];
	if (allowlist === null || typeof allowlist !== "object" || Array.isArray(allowlist)) {
		return [{ kind: "env-allowlist-invalid", detail: "allowlist must be an object" }];
	}
	if (allowlist.version !== 1) problems.push({ kind: "env-allowlist-invalid", detail: "version must be 1" });
	const names = allowlist.names;
	if (!Array.isArray(names)) {
		problems.push({ kind: "env-allowlist-invalid", detail: "names must be an array" });
	} else {
		const seenNames = new Set();
		for (let index = 0; index < names.length; index++) {
			const name = names[index];
			if (typeof name !== "string" || name.length === 0) {
				problems.push({ kind: "env-allowlist-invalid", detail: `name at index ${index} must be a non-empty string` });
			} else if (seenNames.has(name)) {
				problems.push({ kind: "env-allowlist-invalid", detail: `duplicate name ${name}` });
			} else {
				seenNames.add(name);
			}
		}
	}
	const computed = allowlist.computed;
	if (!Array.isArray(computed)) {
		problems.push({ kind: "env-allowlist-invalid", detail: "computed must be an array" });
	} else {
		const seenFiles = new Set();
		for (let index = 0; index < computed.length; index++) {
			const entry = computed[index];
			if (entry === null || typeof entry !== "object" || Array.isArray(entry) || typeof entry.file !== "string") {
				problems.push({ kind: "env-allowlist-invalid", detail: `computed entry at index ${index} needs a non-empty file` });
				continue;
			}
			if (entry.file.length === 0) {
				problems.push({ kind: "env-allowlist-invalid", detail: `computed entry at index ${index} needs a non-empty file` });
				continue;
			}
			if (seenFiles.has(entry.file)) {
				problems.push({ kind: "env-allowlist-invalid", detail: `duplicate computed file ${entry.file}` });
				continue;
			}
			seenFiles.add(entry.file);
			if (typeof entry.reason !== "string" || entry.reason.trim().length === 0) {
				problems.push({ kind: "env-allowlist-invalid", detail: `computed ${entry.file} needs a non-empty reason` });
			}
		}
	}
	return problems;
}

/**
 * Reads and writes must use OPENZEN names, an allowlisted system name, or an
 * allowlisted computed file. The allowlist must pass `checkEnvAllowlist` first;
 * callers skip this scan when the allowlist itself is malformed.
 */
export function checkEnvironmentAccesses({ accesses, allowlist }) {
	const allowedNames = new Set(allowlist.names ?? []);
	const computedFiles = new Set((allowlist.computed ?? []).map((entry) => entry.file));
	const problems = [];
	for (const access of accesses) {
		if (access.computed) {
			if (!computedFiles.has(access.file)) {
				problems.push({
					kind: "env-computed-not-allowlisted",
					detail: `${access.file}:${access.line} computed`,
					file: access.file,
					line: access.line,
					name: null,
					write: access.write,
				});
			}
			continue;
		}
		if (access.name.startsWith("OPENZEN_") || access.name.startsWith("PI_")) continue;
		if (!allowedNames.has(access.name)) {
			problems.push({
				kind: "env-not-openzen",
				detail: `${access.file}:${access.line} ${access.name}${access.write ? " (write)" : ""}`,
				file: access.file,
				line: access.line,
				name: access.name,
				write: access.write,
			});
		}
	}
	return problems;
}

/** Every builtin tool needs exactly one declared approval tier. W0 checks the registry only. */
export function checkToolApprovals({ names, approvals }) {
	const problems = [];
	const knownNames = new Set(names);
	for (const name of names) {
		if (!Object.hasOwn(approvals, name)) {
			problems.push({ kind: "tool-approval-missing", detail: name });
			continue;
		}
		if (!["read", "write", "exec"].includes(approvals[name])) {
			problems.push({ kind: "tool-approval-invalid", detail: `${name}: ${approvals[name]}` });
		}
	}
	for (const name of Object.keys(approvals)) {
		if (!knownNames.has(name)) problems.push({ kind: "tool-approval-unknown", detail: name });
	}
	return problems;
}

/**
 * Every builtin tool needs exactly one target derivation, and a read/write tool whose target is
 * `none` cannot be checked against the path boundary. The runtime treats such a tool as `exec`;
 * this guard rejects it at review time instead.
 */
export function checkToolTargets({ names, approvals, targets }) {
	const problems = [];
	const knownNames = new Set(names);
	for (const name of names) {
		if (!Object.hasOwn(targets, name)) {
			problems.push({ kind: "tool-target-missing", detail: name });
			continue;
		}
		if (!["path", "command", "network", "session", "ui", "subagent", "none"].includes(targets[name])) {
			problems.push({ kind: "tool-target-invalid", detail: `${name}: ${targets[name]}` });
			continue;
		}
		if ((approvals[name] === "read" || approvals[name] === "write") && targets[name] === "none") {
			problems.push({ kind: "tool-target-not-derivable", detail: `${name}: ${approvals[name]}` });
		}
	}
	for (const name of Object.keys(targets)) {
		if (!knownNames.has(name)) problems.push({ kind: "tool-target-unknown", detail: name });
	}
	return problems;
}

/** Collect every name mentioned inside `migrateSettings`; null means the method is missing. */
export function extractMigrateSettingsNames(sourceFile) {
	let method;
	forEachNode(sourceFile, (node) => {
		if (method) return;
		if (isMethodDeclaration(node) && isIdentifier(node.name) && node.name.text === "migrateSettings") {
			method = node;
		}
	});
	if (!method?.body) return null;

	const names = new Set();
	forEachNode(method.body, (node) => {
		if (isIdentifier(node)) {
			names.add(node.text);
			return;
		}
		if (isPropertyAccessExpression(node) && isIdentifier(node.name)) {
			names.add(node.name.text);
			return;
		}
		if (isStringLiteral(node)) names.add(node.text);
	});
	return names;
}

function loadJson(path, label) {
	let content;
	try {
		content = readFileSync(path, "utf8");
	} catch (error) {
		throw new Error(`cannot read ${label} (${path}): ${error.message}`);
	}
	try {
		return JSON.parse(content);
	} catch (error) {
		throw new Error(`invalid ${label} (${path}): ${error.message}`);
	}
}

function writeJson(path, value) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function loadMigrationNames(root) {
	const file = join(root, ...SETTINGS_MANAGER_PATH);
	if (!existsSync(file)) throw new Error(`settings manager not found: ${file}`);
	const program = openSourceProgram({ root, files: [file] });
	try {
		return extractMigrateSettingsNames(program.getSourceFile(file));
	} finally {
		program.close();
	}
}

async function loadSessionRegistry(root) {
	const file = join(root, ...SESSION_REGISTRY_PATH);
	if (!existsSync(file)) throw new Error(`session version registry not found: ${file}`);
	const module = await import(pathToFileURL(file).href);
	const currentVersion = module.CURRENT_SESSION_VERSION;
	const introduced = module.SESSION_ENTRY_INTRODUCED_IN;
	if (!Number.isInteger(currentVersion) || introduced === null || typeof introduced !== "object") {
		throw new Error(`invalid session version registry: ${file}`);
	}
	return { currentVersion, introduced };
}

async function loadToolRegistry(root) {
	const file = join(root, ...TOOL_REGISTRY_PATH);
	if (!existsSync(file)) throw new Error(`builtin tool registry not found: ${file}`);
	const module = await import(pathToFileURL(file).href);
	const names = module.allToolNames;
	const approvals = module.BUILTIN_TOOL_APPROVALS;
	const targets = module.BUILTIN_TOOL_TARGETS;
	if (!names || approvals === null || typeof approvals !== "object" || targets === null || typeof targets !== "object") {
		throw new Error(`invalid builtin tool registry: ${file}`);
	}
	return { names, approvals, targets };
}

async function loadFeatureSessionRegistry(root) {
	const file = join(root, ...FEATURE_SESSION_REGISTRY_PATH);
	if (!existsSync(file)) throw new Error(`feature session-entry registry not found: ${file}`);
	const module = await import(pathToFileURL(file).href);
	const definitions = module.FEATURE_SESSION_ENTRIES;
	if (!isPlainObject(definitions)) {
		throw new Error(`invalid feature session-entry registry: ${file}`);
	}
	return definitions;
}

async function loadFeatureSettingsRegistry(root) {
	const file = join(root, ...FEATURE_SETTINGS_REGISTRY_PATH);
	if (!existsSync(file)) throw new Error(`feature settings registry not found: ${file}`);
	const module = await import(pathToFileURL(file).href);
	const definitions = module.FEATURE_SETTINGS;
	if (!isPlainObject(definitions)) {
		throw new Error(`invalid feature settings registry: ${file}`);
	}
	return definitions;
}

function relativePath(root, file) {
	return relative(root, file).replaceAll("\\", "/");
}

function collectEnvironmentAudit(root) {
	const files = collectPackageSourceFiles(root);
	const accesses = [];
	if (files.length === 0) return accesses;
	const program = openSourceProgram({ root, files });
	try {
		for (const file of files) {
			const sourceFile = program.getSourceFile(file);
			const relativeFile = relativePath(root, file);
			for (const access of collectEnvAccesses(sourceFile)) {
				accesses.push({ file: relativeFile, ...access });
			}
		}
	} finally {
		program.close();
	}
	return accesses;
}

function collectIdentityEnvProblems(root) {
	const violations = collectIdentityViolations({ root });
	const baseline = loadBaseline(join(root, ...IDENTITY_BASELINE_PATH));
	const { fresh } = compareBaseline(violations, baseline.entries, {
		keyOf: (item) => `${item.file}|${item.kind}|${item.token}`,
	});
	return fresh
		.filter((item) => item.kind === "env-read" || item.kind === "env-write")
		.map((item) => ({
			kind: "identity-env",
			detail: `${item.file}:${item.line}:${item.column} ${item.kind} ${item.token}; rerun check:identity --accept-new --reason <text>`,
			file: item.file,
			line: item.line,
			name: item.token,
			write: item.kind === "env-write",
		}));
}

function printProblems(problems) {
	for (const problem of problems) {
		console.error(`${problem.kind}: ${problem.detail}`);
	}
}

function parseCliArgs(args) {
	return parseArgs({
		args,
		options: {
			root: { type: "string" },
			update: { type: "boolean" },
			"accept-new": { type: "boolean" },
			reason: { type: "string" },
			json: { type: "boolean" },
		},
		allowPositionals: false,
		strict: true,
	}).values;
}

async function runCli(args) {
	let values;
	try {
		values = parseCliArgs(args);
	} catch (error) {
		console.error(error.message);
		return 2;
	}

	const root = resolve(values.root ?? process.cwd());
	const update = values.update === true;
	const acceptNew = values["accept-new"] === true;
	if (update && acceptNew) {
		console.error("--update and --accept-new are mutually exclusive");
		return 2;
	}
	if (values.reason !== undefined && !acceptNew) {
		console.error("--reason requires --accept-new");
		return 2;
	}
	if (acceptNew && (values.reason ?? "").trim().length === 0) {
		console.error("--accept-new requires a non-empty --reason");
		return 2;
	}

	const schema = loadJson(join(root, ...SETTINGS_SCHEMA_PATH), "settings schema");
	const retirements = loadJson(join(root, ...SETTINGS_RETIREMENTS_PATH), "settings retirements");
	const settingsBaselinePath = join(root, ...SETTINGS_BASELINE_PATH);
	const settingsBaseline = existsSync(settingsBaselinePath)
		? loadJson(settingsBaselinePath, "settings baseline")
		: undefined;
	const sessionBaselinePath = join(root, ...SESSION_BASELINE_PATH);
	const sessionSnapshot = existsSync(sessionBaselinePath)
		? loadJson(sessionBaselinePath, "session entry snapshot")
		: undefined;
	const { currentVersion, introduced } = await loadSessionRegistry(root);
	const featureSessionBaselinePath = join(root, ...FEATURE_SESSION_BASELINE_PATH);
	const featureSessionSnapshot = existsSync(featureSessionBaselinePath)
		? loadJson(featureSessionBaselinePath, "feature session-entry baseline")
		: undefined;
	const featureSessionDefinitions = await loadFeatureSessionRegistry(root);
	const featureSettingsDefinitions = await loadFeatureSettingsRegistry(root);
	const featureSettingsMigrations = collectFeatureSettingsMigrationNames(featureSettingsDefinitions);
	const settingsMigrationNames = loadMigrationNames(root);
	const migrationNames =
		settingsMigrationNames === null
			? null
			: new Set([...settingsMigrationNames, ...featureSettingsMigrations.names]);
	const envAllowlist = loadJson(join(root, ...ENV_ALLOWLIST_PATH), "environment allowlist");
	const envAllowlistProblems = checkEnvAllowlist(envAllowlist);
	// A malformed allowlist is already reported; skip the access audit rather than
	// repeating the error or throwing inside checkEnvironmentAccesses.
	const envProblems =
		envAllowlistProblems.length > 0
			? []
			: checkEnvironmentAccesses({
					accesses: collectEnvironmentAudit(root),
					allowlist: envAllowlist,
				});
	const identityProblems = collectIdentityEnvProblems(root);
	const { names: toolNames, approvals: toolApprovals, targets: toolTargets } = await loadToolRegistry(root);
	const toolProblems = [
		...checkToolApprovals({ names: toolNames, approvals: toolApprovals }),
		...checkToolTargets({ names: toolNames, approvals: toolApprovals, targets: toolTargets }),
	];

	const settingsInput = {
		schema,
		snapshot: settingsBaseline,
		retirements,
		migrationNames,
		acceptNew,
		reason: values.reason ?? "",
	};
	const sessionInput = {
		currentVersion,
		introduced,
		snapshot: sessionSnapshot,
		acceptNew,
		reason: values.reason ?? "",
	};
	const featureEntryInput = {
		definitions: featureSessionDefinitions,
		snapshot: featureSessionSnapshot,
		acceptNew,
		reason: values.reason ?? "",
	};

	if (!update && !acceptNew) {
		const problems = [
			...checkSettingsMigrations({ schema, baseline: settingsBaseline, retirements, migrationNames }),
			...checkSessionEntryVersions({ currentVersion, introduced, snapshot: sessionSnapshot }),
			...checkFeatureSessionEntries({
				definitions: featureSessionDefinitions,
				snapshot: featureSessionSnapshot,
			}),
			...featureSettingsMigrations.problems,
			...envAllowlistProblems,
			...envProblems,
			...identityProblems,
			...toolProblems,
		];
		if (values.json) {
			console.log(JSON.stringify({ problems, blocked: [] }, null, 2));
		} else {
			printProblems(problems);
		}
		return problems.length > 0 ? 1 : 0;
	}

	const settingsResult = updateSettingsSnapshot(settingsInput);
	const sessionResult = updateSessionSnapshot(sessionInput);
	const featureEntryResult = updateFeatureEntrySnapshot(featureEntryInput);
	const blocked = [
		...settingsResult.blocked,
		...sessionResult.blocked,
		...featureEntryResult.blocked,
		...featureSettingsMigrations.problems,
		...envAllowlistProblems,
		...envProblems,
		...identityProblems,
		...toolProblems,
	];
	if (values.json) {
		console.log(JSON.stringify({ problems: [], blocked }, null, 2));
	} else if (blocked.length > 0) {
		printProblems(blocked);
	}
	if (blocked.length > 0) return 1;
	writeJson(settingsBaselinePath, settingsResult.snapshot);
	writeJson(sessionBaselinePath, sessionResult.snapshot);
	if (featureEntryResult.snapshot !== null) {
		writeJson(featureSessionBaselinePath, featureEntryResult.snapshot);
	}
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = await runCli(process.argv.slice(2));
}
