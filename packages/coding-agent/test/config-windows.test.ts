import { afterEach, describe, expect, test } from "vitest";
import {
	detectInstallMethod,
	getSelfUpdateCommand,
	getSelfUpdateUnavailableInstruction,
	getUpdateInstruction,
} from "../src/config.ts";

const execPathDescriptor = Object.getOwnPropertyDescriptor(process, "execPath");
const originalPath = process.env.PATH;
const originalPiPackageDir = process.env.OPENZEN_PACKAGE_DIR;

function setExecPath(value: string): void {
	Object.defineProperty(process, "execPath", { value, configurable: true });
}

/** A realistic Windows npm global install: <prefix>\node_modules\<pkg>, with no POSIX lib/ segment. */
function useWindowsNpmInstall(): void {
	const packageDir = "C:\\Users\\Admin\\AppData\\Roaming\\npm\\node_modules\\@earendil-works\\pi-coding-agent";
	process.env.OPENZEN_PACKAGE_DIR = packageDir;
	setExecPath(`${packageDir}\\dist\\cli.js`);
	// No package manager on PATH, so the managed-install check cannot consult `npm root -g`.
	process.env.PATH = "";
}

afterEach(() => {
	if (execPathDescriptor) Object.defineProperty(process, "execPath", execPathDescriptor);
	if (originalPath === undefined) delete process.env.PATH;
	else process.env.PATH = originalPath;
	if (originalPiPackageDir === undefined) delete process.env.OPENZEN_PACKAGE_DIR;
	else process.env.OPENZEN_PACKAGE_DIR = originalPiPackageDir;
});

// Windows-only coverage for the POSIX fixtures skipped in config.test.ts.
describe("Windows self-update detection", () => {
	test.skipIf(process.platform !== "win32")("detects npm but does not infer a self-update prefix", () => {
		useWindowsNpmInstall();

		expect(detectInstallMethod()).toBe("npm");
		expect(getSelfUpdateCommand("openzen")).toBeUndefined();
		expect(getUpdateInstruction("openzen")).toBe("Run: npm install -g --ignore-scripts --min-release-age=0 openzen");
	});

	test.skipIf(process.platform !== "win32")(
		"falls back to a generic instruction instead of claiming an unwritable install",
		() => {
			useWindowsNpmInstall();

			// Windows npm prefixes are not inferred, and chmod cannot make a directory unwritable for
			// accessSync(W_OK) on Windows, so the install is never reported as "managed but unwritable".
			expect(getSelfUpdateUnavailableInstruction("openzen")).toBe(
				"Update openzen using the package manager, wrapper, or source checkout that provides this installation.",
			);
		},
	);
});
