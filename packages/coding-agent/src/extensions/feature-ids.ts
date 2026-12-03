/**
 * Pure data: the ids of first-party product features.
 *
 * Approval policy imports this module to decide which builtin-backed tools carry an authoritative
 * declared tier. It must not import feature factories or any module that reaches them.
 */
export const FEATURE_IDS: ReadonlySet<string> = new Set([
	// Every FeatureModule.id, e.g. "task". Kept in sync with featureModules by the module-load
	// assertion in ./index.ts and by scripts/check-features.mjs.
]);
