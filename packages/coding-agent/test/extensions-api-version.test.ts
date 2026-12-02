import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadExtensions } from "../src/core/extensions/loader.ts";

const temporaryDirectories: string[] = [];

function createExtensionDirectory(): { directory: string; extensionsDir: string } {
	const directory = mkdtempSync(join(tmpdir(), "openzen-extension-api-version-"));
	temporaryDirectories.push(directory);
	const extensionsDir = join(directory, "extensions");
	mkdirSync(extensionsDir, { recursive: true });
	return { directory, extensionsDir };
}

function writeExtension(path: string, code: string): void {
	writeFileSync(join(path, "extension.ts"), code);
}

const REGISTER_COMMAND = `
	export default function(pi) {
		pi.registerCommand("test", { handler: async () => {} });
	}
`;

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

describe("extension apiVersion", () => {
	it("loads an extension without apiVersion as legacy v0 with a warning", async () => {
		const { directory, extensionsDir } = createExtensionDirectory();
		writeExtension(extensionsDir, REGISTER_COMMAND);

		const result = await loadExtensions([join(extensionsDir, "extension.ts")], directory);

		expect(result.errors).toEqual([]);
		expect(result.extensions).toHaveLength(1);
		expect(result.warnings).toHaveLength(1);
		expect(result.warnings?.[0]?.warning).toContain("apiVersion");
		expect(result.warnings?.[0]?.warning).toContain("legacy v0");
	});

	it("loads an extension that declares the current apiVersion without a warning", async () => {
		const { directory, extensionsDir } = createExtensionDirectory();
		writeExtension(extensionsDir, `export const apiVersion = 1;\n${REGISTER_COMMAND}`);

		const result = await loadExtensions([join(extensionsDir, "extension.ts")], directory);

		expect(result.errors).toEqual([]);
		expect(result.extensions).toHaveLength(1);
		expect(result.warnings).toEqual([]);
	});

	it("loads an explicit legacy v0 extension", async () => {
		const { directory, extensionsDir } = createExtensionDirectory();
		writeExtension(extensionsDir, `export const apiVersion = 0;\n${REGISTER_COMMAND}`);

		const result = await loadExtensions([join(extensionsDir, "extension.ts")], directory);

		expect(result.errors).toEqual([]);
		expect(result.extensions).toHaveLength(1);
		expect(result.warnings).toEqual([]);
	});

	it("refuses an explicit incompatible major before running the factory", async () => {
		const { directory, extensionsDir } = createExtensionDirectory();
		const marker = join(directory, "factory-ran.txt");
		writeExtension(
			extensionsDir,
			`
				import { writeFileSync } from "node:fs";
				export const apiVersion = 2;
				export default function(pi) {
					writeFileSync(${JSON.stringify(marker)}, "ran");
					pi.registerCommand("test", { handler: async () => {} });
				}
			`,
		);

		const result = await loadExtensions([join(extensionsDir, "extension.ts")], directory);

		expect(result.extensions).toEqual([]);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]?.error).toContain("apiVersion 2");
		expect(existsSync(marker)).toBe(false);
	});

	it("refuses a non-integer apiVersion", async () => {
		const { directory, extensionsDir } = createExtensionDirectory();
		writeExtension(extensionsDir, `export const apiVersion = "1";\n${REGISTER_COMMAND}`);

		const result = await loadExtensions([join(extensionsDir, "extension.ts")], directory);

		expect(result.extensions).toEqual([]);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]?.error).toContain("apiVersion");
	});
});
