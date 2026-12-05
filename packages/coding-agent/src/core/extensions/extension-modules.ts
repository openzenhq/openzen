/**
 * Extension module aliases.
 *
 * Extensions written for OpenZen import `@openzenhq/pi-*` (or `openzen`). Extensions written for
 * upstream pi import `@earendil-works/pi-*` or the older `@mariozechner/pi-*`; the loader maps all
 * three scopes to the same bundled module so an extension never pulls a second copy from npm.
 *
 * This module is pure data and must stay a leaf: the loader, the virtual module map, the resource
 * loader, and the source runtime all read it. `scripts/check-extension-aliases.mjs` enforces that
 * no other source file imports an upstream scope.
 */

/** Bundled module identity, independent of the scope an extension imports. */
export type ExtensionModuleKey =
	| "coding-agent"
	| "agent-core"
	| "tui"
	| "ai"
	| "ai/compat"
	| "ai/models"
	| "ai/oauth"
	| "ai/providers/all"
	| "typebox"
	| "typebox/compile"
	| "typebox/value";

export interface ExtensionModuleAlias {
	readonly key: ExtensionModuleKey;
	/** Every specifier that resolves to the module. */
	readonly specifiers: readonly string[];
}

export const EXTENSION_MODULE_ALIASES: readonly ExtensionModuleAlias[] = [
	{
		key: "coding-agent",
		specifiers: ["openzen", "@earendil-works/pi-coding-agent", "@mariozechner/pi-coding-agent"],
	},
	{
		key: "agent-core",
		specifiers: ["@openzenhq/pi-agent-core", "@earendil-works/pi-agent-core", "@mariozechner/pi-agent-core"],
	},
	{
		key: "tui",
		specifiers: ["@openzenhq/pi-tui", "@earendil-works/pi-tui", "@mariozechner/pi-tui"],
	},
	{
		key: "ai",
		specifiers: ["@openzenhq/pi-ai", "@earendil-works/pi-ai", "@mariozechner/pi-ai"],
	},
	{
		key: "ai/compat",
		specifiers: ["@openzenhq/pi-ai/compat", "@earendil-works/pi-ai/compat", "@mariozechner/pi-ai/compat"],
	},
	{
		key: "ai/models",
		specifiers: ["@openzenhq/pi-ai/models", "@earendil-works/pi-ai/models", "@mariozechner/pi-ai/models"],
	},
	{
		key: "ai/oauth",
		specifiers: ["@openzenhq/pi-ai/oauth", "@earendil-works/pi-ai/oauth", "@mariozechner/pi-ai/oauth"],
	},
	{
		key: "ai/providers/all",
		specifiers: [
			"@openzenhq/pi-ai/providers/all",
			"@earendil-works/pi-ai/providers/all",
			"@mariozechner/pi-ai/providers/all",
		],
	},
	{ key: "typebox", specifiers: ["typebox", "@sinclair/typebox"] },
	{ key: "typebox/compile", specifiers: ["typebox/compile", "@sinclair/typebox/compile"] },
	{ key: "typebox/value", specifiers: ["typebox/value", "@sinclair/typebox/value"] },
];

/** Scopes used by extensions written for upstream pi. Only the loader boundary may name them. */
export const UPSTREAM_MODULE_SCOPES = ["@earendil-works/", "@mariozechner/"] as const;

/** Scope used by OpenZen's own workspace packages. */
export const INTERNAL_MODULE_SCOPE = "@openzenhq/";

/** The published package name, which also resolves to the coding-agent module. */
export const PUBLISHED_MODULE_SPECIFIER = "openzen";

function isPackageRoot(specifier: string): boolean {
	if (specifier.startsWith("@")) {
		const slash = specifier.indexOf("/");
		return slash !== -1 && specifier.indexOf("/", slash + 1) === -1;
	}
	return !specifier.includes("/");
}

/** Root package names the extension host provides, so an extension never installs a duplicate. */
export const EXTENSION_MODULE_PACKAGE_ROOTS: readonly string[] = [
	...new Set(EXTENSION_MODULE_ALIASES.flatMap((alias) => alias.specifiers.filter(isPackageRoot))),
].sort();
