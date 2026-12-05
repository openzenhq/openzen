import { describe, expect, it } from "vitest";
import {
	EXTENSION_MODULE_ALIASES,
	EXTENSION_MODULE_PACKAGE_ROOTS,
	INTERNAL_MODULE_SCOPE,
	PUBLISHED_MODULE_SPECIFIER,
	UPSTREAM_MODULE_SCOPES,
} from "../../src/core/extensions/extension-modules.ts";

function isUpstream(specifier: string): boolean {
	return UPSTREAM_MODULE_SCOPES.some((scope) => specifier.startsWith(scope));
}

function isInternal(specifier: string): boolean {
	return specifier.startsWith(INTERNAL_MODULE_SCOPE) || specifier === PUBLISHED_MODULE_SPECIFIER;
}

describe("extension module aliases", () => {
	it("maps every specifier exactly once", () => {
		const seen = new Set<string>();
		for (const alias of EXTENSION_MODULE_ALIASES) {
			for (const specifier of alias.specifiers) {
				expect(seen.has(specifier), specifier).toBe(false);
				seen.add(specifier);
			}
		}
	});

	it("gives every upstream specifier an internal sibling", () => {
		for (const alias of EXTENSION_MODULE_ALIASES) {
			if (!alias.specifiers.some(isUpstream)) continue;
			expect(alias.specifiers.some(isInternal), alias.key).toBe(true);
		}
	});

	it("lists root package names for host-provided packages", () => {
		for (const root of EXTENSION_MODULE_PACKAGE_ROOTS) {
			expect(
				EXTENSION_MODULE_ALIASES.some((alias) => alias.specifiers.includes(root)),
				root,
			).toBe(true);
		}
		expect(EXTENSION_MODULE_PACKAGE_ROOTS).toEqual([
			"@earendil-works/pi-agent-core",
			"@earendil-works/pi-ai",
			"@earendil-works/pi-coding-agent",
			"@earendil-works/pi-tui",
			"@mariozechner/pi-agent-core",
			"@mariozechner/pi-ai",
			"@mariozechner/pi-coding-agent",
			"@mariozechner/pi-tui",
			"@openzenhq/pi-agent-core",
			"@openzenhq/pi-ai",
			"@openzenhq/pi-tui",
			"@sinclair/typebox",
			"openzen",
			"typebox",
		]);
	});
});
