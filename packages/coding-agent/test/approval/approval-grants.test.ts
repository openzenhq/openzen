import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { ApprovalGrantCache } from "../../src/core/approval-cache.ts";

const base = join(sep, "workspace");
const file = join(base, "src", "file.ts");
const folder = join(base, "src");
const nested = join(folder, "nested", "file.ts");
const sibling = join(base, "other", "file.ts");

function cacheWith(
	tier: "read" | "write" | "exec",
	targets: Parameters<ApprovalGrantCache["add"]>[3],
): ApprovalGrantCache {
	const cache = new ApprovalGrantCache();
	cache.add(tier, "tool", "args-key", targets);
	return cache;
}

describe("session approval grants", () => {
	it("lets a write grant cover read but not the reverse", () => {
		const writeGrant = cacheWith("write", [{ kind: "path", path: file, scope: "file" }]);
		expect(writeGrant.matches("read", "read", "k", [{ kind: "path", path: file, scope: "file" }])).toBe(true);
		expect(writeGrant.matches("write", "write", "k", [{ kind: "path", path: file, scope: "file" }])).toBe(true);

		const readGrant = cacheWith("read", [{ kind: "path", path: file, scope: "file" }]);
		expect(readGrant.matches("write", "write", "k", [{ kind: "path", path: file, scope: "file" }])).toBe(false);
	});

	it("covers direct folder children but not a subdirectory", () => {
		const folderGrant = cacheWith("read", [{ kind: "path", path: folder, scope: "folder" }]);
		expect(
			folderGrant.matches("read", "read", "k", [{ kind: "path", path: join(folder, "child.ts"), scope: "file" }]),
		).toBe(true);
		expect(folderGrant.matches("read", "read", "k", [{ kind: "path", path: nested, scope: "file" }])).toBe(false);
		expect(folderGrant.matches("read", "read", "k", [{ kind: "path", path: sibling, scope: "file" }])).toBe(false);
	});

	it("requires a tree grant for a search", () => {
		const fileGrant = cacheWith("read", [{ kind: "path", path: folder, scope: "file" }]);
		expect(fileGrant.matches("read", "grep", "k", [{ kind: "path", path: folder, scope: "tree" }])).toBe(false);
		const treeGrant = cacheWith("read", [{ kind: "path", path: folder, scope: "tree" }]);
		expect(treeGrant.matches("read", "grep", "k", [{ kind: "path", path: folder, scope: "tree" }])).toBe(true);
		expect(treeGrant.matches("read", "grep", "k", [{ kind: "path", path: nested, scope: "tree" }])).toBe(true);
	});

	it("binds exec grants to the exact tool and argument key", () => {
		const cache = new ApprovalGrantCache();
		cache.add("exec", "bash", "same-args", [{ kind: "command", command: "git status" }]);
		expect(cache.matches("exec", "bash", "same-args", [])).toBe(true);
		expect(cache.matches("exec", "bash", "git status && rm -rf build", [])).toBe(false);
		expect(cache.matches("exec", "powershell", "same-args", [])).toBe(false);
	});

	it("requires every target of a call to be covered", () => {
		const cache = cacheWith("read", [{ kind: "path", path: file, scope: "file" }]);
		expect(
			cache.matches("read", "read", "k", [
				{ kind: "path", path: file, scope: "file" },
				{ kind: "path", path: sibling, scope: "file" },
			]),
		).toBe(false);
	});
});
