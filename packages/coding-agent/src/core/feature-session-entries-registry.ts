/**
 * The registered typed session entries.
 *
 * Feature modules import only `feature-session-entries.ts`; this registry imports their entry
 * definitions and aggregates them. It throws at module load on a mismatched key, a duplicate, or
 * an invalid namespace. The feature session-entry baseline is validated by check-foundation.
 */
import {
	CORE_JOB_ENTRY,
	isFeatureSessionEntryType,
	registerFeatureSessionEntryDefinitions,
} from "./feature-session-entries.ts";

export function assertFeatureSessionEntriesRegistry(
	definitions: Readonly<Record<string, { readonly customType: string }>>,
): void {
	const seen = new Set<string>();
	for (const [key, definition] of Object.entries(definitions)) {
		if (key !== definition.customType) {
			throw new Error(`Feature session entry key "${key}" does not equal its customType`);
		}
		if (!isFeatureSessionEntryType(definition.customType)) {
			throw new Error(`Feature session entry customType "${definition.customType}" is not namespaced kebab-case`);
		}
		if (seen.has(definition.customType)) {
			throw new Error(`Feature session entry customType "${definition.customType}" is registered twice`);
		}
		seen.add(definition.customType);
	}
}

export const FEATURE_SESSION_ENTRIES = {
	"core.job": CORE_JOB_ENTRY,
} as const;

assertFeatureSessionEntriesRegistry(FEATURE_SESSION_ENTRIES);

registerFeatureSessionEntryDefinitions(FEATURE_SESSION_ENTRIES);
