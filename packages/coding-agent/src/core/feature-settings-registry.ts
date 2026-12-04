/**
 * The registered feature settings definitions.
 *
 * Each key is a definition's namespace; `as const` keeps the literal names so FeatureSettings
 * stays precise. A runtime check rejects a key that does not equal its definition's namespace, a
 * duplicate, or an invalid feature id. This module imports feature settings modules; feature
 * modules import only feature-settings.ts, so there is no import cycle.
 */
import type { Static } from "typebox";
import { registerFeatureSettingsDefinitions } from "./feature-settings.ts";

const NAMESPACE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export function assertFeatureSettingsRegistry(
	definitions: Readonly<Record<string, { readonly namespace: string }>>,
): void {
	const seen = new Set<string>();
	for (const [key, definition] of Object.entries(definitions)) {
		if (key !== definition.namespace) {
			throw new Error(`Feature settings key "${key}" does not equal its namespace`);
		}
		if (!NAMESPACE_PATTERN.test(definition.namespace)) {
			throw new Error(`Feature settings namespace "${definition.namespace}" is not a kebab-case feature id`);
		}
		if (seen.has(definition.namespace)) {
			throw new Error(`Feature settings namespace "${definition.namespace}" is registered twice`);
		}
		seen.add(definition.namespace);
	}
}

export const FEATURE_SETTINGS = {
	// Future feature settings definitions are imported and registered here.
} as const;

export type FeatureSettings = {
	[K in keyof typeof FEATURE_SETTINGS]?: Static<(typeof FEATURE_SETTINGS)[K]["schema"]>;
};

registerFeatureSettingsDefinitions(FEATURE_SETTINGS);
assertFeatureSettingsRegistry(FEATURE_SETTINGS);
