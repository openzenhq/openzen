import type { ExtensionFactory, InlineExtension } from "../core/extensions/types.ts";
import codemodeExtension from "./codemode/index.ts";
import { FEATURE_IDS } from "./feature-ids.ts";
import llamaExtension from "./llama/index.ts";
import mcpExtensionFactory from "./mcp/index.ts";
import toolSearchExtension from "./tool-search/index.ts";

/** A first-party product feature. Infrastructure extensions stay in infrastructureExtensions. */
export interface FeatureModule {
	/** Directory name below src/; kebab-case; unique; not a reserved top-level name. */
	readonly id: string;
	/** The feature's default export from src/<id>/index.ts. */
	readonly factory: ExtensionFactory;
	/** An extension that registers a conflicting tool/command may replace this feature. Default false. */
	readonly replaceable?: boolean;
	/** Hidden from the startup Extensions list; still loaded as builtin:<id>. Default false. */
	readonly hidden?: boolean;
}

export const featureModules: readonly FeatureModule[] = [
	// Product features, in load order. Every id must be in FEATURE_IDS; the module-load
	// assertion below rejects a missing or extra id.
];

/** Internal consistency guard, exported so the registry test can exercise it with fixtures. */
export function assertFeatureRegistry(ids: ReadonlySet<string>, modules: readonly FeatureModule[]): void {
	for (const feature of modules) {
		if (!ids.has(feature.id)) throw new Error(`Feature module ${feature.id} is absent from FEATURE_IDS`);
	}
	if (ids.size !== modules.length) throw new Error("FEATURE_IDS and featureModules disagree");
	if (new Set(modules.map((feature) => feature.id)).size !== modules.length) {
		throw new Error("featureModules contains duplicate ids");
	}
}

assertFeatureRegistry(FEATURE_IDS, featureModules);

const infrastructureExtensions: readonly InlineExtension[] = [
	{ name: "llama.cpp", factory: llamaExtension, builtin: true, hidden: true },
	// Replaceable: an extension that registers `codemode`, `tool_search`, or `/mcp` (such as a third-party
	// MCP extension) takes over instead of running alongside the built-in one.
	{ name: "codemode", factory: codemodeExtension, replaceable: true, builtin: true, hidden: true },
	{ name: "tool-search", factory: toolSearchExtension, replaceable: true, builtin: true, hidden: true },
];

// The existing mcp entry, kept last so its payload tap observes every co-resident mutation,
// including feature tools. Infrastructure builtins stay hidden from the startup list.
const mcpExtension: InlineExtension = {
	name: "mcp",
	factory: mcpExtensionFactory,
	replaceable: true,
	builtin: true,
	hidden: true,
};

/** Internal composition helper, exported so the registry test can exercise it with fixtures. */
export function composeBuiltInExtensions(features: readonly FeatureModule[]): readonly InlineExtension[] {
	return [
		...infrastructureExtensions,
		...features.map((feature) => ({
			name: feature.id,
			factory: feature.factory,
			builtin: true,
			...(feature.replaceable ? { replaceable: true } : {}),
			...(feature.hidden ? { hidden: true } : {}),
		})),
		mcpExtension,
	];
}

export const builtInExtensions: readonly InlineExtension[] = composeBuiltInExtensions(featureModules);
