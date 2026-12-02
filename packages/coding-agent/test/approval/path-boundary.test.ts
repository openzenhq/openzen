import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createSearchResultFilterSync,
	isSensitivePolicyPath,
	PathBoundary,
	resolveDeepestExistingAncestorSync,
} from "../../src/core/path-boundary.ts";

const posixSymlinks = process.platform !== "win32";
const windowsOnly = process.platform === "win32";

describe("canonical path boundary", () => {
	let root: string;
	let workspace: string;
	let home: string;
	let outside: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "openzen-path-boundary-"));
		workspace = join(root, "workspace");
		home = join(root, "home");
		outside = join(root, "outside");
		mkdirSync(workspace, { recursive: true });
		mkdirSync(join(home, ".ssh"), { recursive: true });
		mkdirSync(join(home, ".aws"), { recursive: true });
		mkdirSync(outside, { recursive: true });
		writeFileSync(join(workspace, "normal.txt"), "normal");
		writeFileSync(join(workspace, ".env"), "TOKEN=secret");
		writeFileSync(join(home, ".ssh", "id_rsa"), "private");
		writeFileSync(join(home, ".aws", "credentials"), "cloud");
		writeFileSync(join(outside, "outside.txt"), "outside");
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	function boundary(): PathBoundary {
		return new PathBoundary({ workspaceRoots: [workspace], homeDir: home });
	}

	it("classifies a workspace file as inside and not sensitive", () => {
		const paths = boundary();
		const canonical = paths.canonicalizeSync("normal.txt", workspace);
		expect(paths.classify(canonical)).toMatchObject({ insideWorkspace: true, sensitive: false });
	});

	it("classifies an outside file as outside", () => {
		const paths = boundary();
		const canonical = paths.canonicalizeSync(join(outside, "outside.txt"), workspace);
		expect(paths.classify(canonical).insideWorkspace).toBe(false);
	});

	it("marks .env files as sensitive", () => {
		const paths = boundary();
		const canonical = paths.canonicalizeSync(".env", workspace);
		expect(paths.classify(canonical).sensitive).toBe(true);
		expect(isSensitivePolicyPath(canonical, paths.canonicalizeSync(home, workspace), paths.caseFolded)).toBe(true);
	});

	it("expands ~ before classifying home paths", () => {
		const paths = boundary();
		const canonical = paths.canonicalizeSync("~/.ssh/id_rsa", workspace);
		expect(paths.classify(canonical)).toMatchObject({ insideWorkspace: false, sensitive: true });
	});

	it("marks home ssh and cloud credential paths as sensitive", () => {
		const paths = boundary();
		const ssh = paths.canonicalizeSync(join(home, ".ssh", "id_rsa"), workspace);
		const aws = paths.canonicalizeSync(join(home, ".aws", "credentials"), workspace);
		expect(paths.classify(ssh).sensitive).toBe(true);
		expect(paths.classify(aws).sensitive).toBe(true);
	});

	it("resolves a missing tail through the deepest existing ancestor", () => {
		const missing = join(workspace, "nested", "missing.txt");
		expect(resolveDeepestExistingAncestorSync(missing)).toBe(
			join(boundary().canonicalizeSync(workspace, workspace), "nested", "missing.txt"),
		);
	});

	it.skipIf(!posixSymlinks)("follows a workspace symlink into a sensitive home directory", () => {
		symlinkSync(join(home, ".ssh"), join(workspace, "ssh-link"));
		const paths = boundary();
		const canonical = paths.canonicalizeSync("ssh-link/id_rsa", workspace);
		expect(paths.classify(canonical)).toMatchObject({ insideWorkspace: false, sensitive: true });
	});

	it.skipIf(!posixSymlinks)("filters sensitive, outside and symlinked results", () => {
		symlinkSync(join(outside, "outside.txt"), join(workspace, "outside-link.txt"));
		const filter = createSearchResultFilterSync(workspace, workspace, boundary());
		expect(filter.allows(join(workspace, "normal.txt"))).toBe(true);
		expect(filter.allows(join(workspace, ".env"))).toBe(false);
		expect(filter.allows(join(outside, "outside.txt"))).toBe(false);
		expect(filter.allows(join(workspace, "outside-link.txt"))).toBe(false);
	});

	it("drops a result whose path cannot be resolved", () => {
		const filter = createSearchResultFilterSync(workspace, workspace, boundary());
		expect(filter.allows(`${workspace}\u0000bad`)).toBe(false);
	});

	it.skipIf(!windowsOnly)("does not let a case variant bypass workspace classification", () => {
		writeFileSync(join(workspace, "Secret.txt"), "case");
		const paths = boundary();
		const canonical = paths.canonicalizeSync("secret.txt", workspace);
		expect(paths.caseFolded).toBe(true);
		expect(paths.samePath(canonical, paths.canonicalizeSync("Secret.txt", workspace))).toBe(true);
		expect(paths.classify(canonical).insideWorkspace).toBe(true);
	});

	it.skipIf(!windowsOnly)("strips trailing dots and spaces on Windows", () => {
		const paths = boundary();
		const plain = paths.canonicalizeSync("normal.txt", workspace);
		const aliased = paths.canonicalizeSync("normal.txt. ", workspace);
		expect(paths.samePath(plain, aliased)).toBe(true);
	});

	it.skipIf(!windowsOnly)("does not let an 8.3 alias bypass resolution", (ctx) => {
		const longName = "a very long file name.txt";
		const longPath = join(workspace, longName);
		writeFileSync(longPath, "short");
		let listing: string;
		try {
			listing = execFileSync("cmd.exe", ["/d", "/c", "dir", "/x", workspace], { encoding: "utf8" });
		} catch (error) {
			ctx.skip(`8.3 alias unavailable: dir /x failed (${error instanceof Error ? error.message : String(error)})`);
			return;
		}
		const line = listing.split(/\r?\n/).find((entry) => entry.includes(longName));
		const shortName = line
			?.trim()
			.split(/\s+/)
			.find((token) => /~\d+\./.test(token));
		if (!shortName) {
			ctx.skip("8.3 alias unavailable: dir /x did not report a short name");
			return;
		}
		const shortPath = join(workspace, shortName);
		const paths = boundary();
		expect(
			paths.samePath(paths.canonicalizeSync(shortPath, workspace), paths.canonicalizeSync(longPath, workspace)),
		).toBe(true);
	});
});
