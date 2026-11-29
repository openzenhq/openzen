import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

interface CodingAgentPackageJson {
	bin: Record<string, string>;
	main: string;
	exports: {
		".": { import: string; types: string };
		"./rpc-entry": { import: string };
	};
}

const packageJson = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as CodingAgentPackageJson;

describe("package distribution entrypoints", () => {
	// OpenZen publishes one package, so every runtime entrypoint uses the bundle: it inlines the
	// workspace packages, and `scripts/build-coding-agent-bundle.mjs` fails when one stays external.
	test("uses the bundle for every runtime entrypoint", () => {
		expect(Object.values(packageJson.bin)).toEqual(["dist/bundle/cli.js"]);
		expect(packageJson.main).toBe("./dist/bundle/index.js");
		expect(packageJson.exports["."].import).toBe("./dist/bundle/index.js");
		expect(packageJson.exports["./rpc-entry"].import).toBe("./dist/bundle/rpc-entry.js");
	});
});
