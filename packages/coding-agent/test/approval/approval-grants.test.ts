import { rmSync } from "node:fs";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalGrantCache, type PathComparator } from "../../src/core/approval-cache.ts";
import { PathBoundary } from "../../src/core/path-boundary.ts";
import { makeDirs } from "./approval-test-helpers.ts";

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

	it("compares paths exactly when no boundary comparator is supplied", () => {
		const cache = cacheWith("read", [{ kind: "path", path: "/Notes/a.txt", scope: "file" }]);
		expect(cache.matches("read", "read", "k", [{ kind: "path", path: "/notes/a.txt", scope: "file" }])).toBe(false);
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

	it("ignores UI targets for matching but still requires a real grant", () => {
		const ui = { kind: "ui" as const, operation: "prompt" as const };
		const uiOnly = new ApprovalGrantCache();
		expect(uiOnly.matches("read", "ask", "k", [ui])).toBe(false);

		const cache = cacheWith("read", [{ kind: "path", path: file, scope: "file" }]);
		expect(cache.matches("read", "ask", "k", [ui, { kind: "path", path: file, scope: "file" }])).toBe(true);
	});

	it("covers network URLs by grant scope and method", () => {
		const target = (url: string, scope: "url" | "origin" | "host", method?: string) => ({
			kind: "network" as const,
			url,
			...(method === undefined ? {} : { method }),
			scope,
		});

		const urlGrant = cacheWith("read", [target("https://example.com/a", "url", "GET")]);
		expect(urlGrant.matches("read", "fetch", "k", [target("https://example.com/a", "url", "GET")])).toBe(true);
		expect(urlGrant.matches("read", "fetch", "k", [target("https://example.com/a", "url", "POST")])).toBe(false);
		expect(urlGrant.matches("read", "fetch", "k", [target("https://example.com/b", "url", "GET")])).toBe(false);

		const originGrant = cacheWith("read", [target("https://example.com:8443/a", "origin", "GET")]);
		expect(originGrant.matches("read", "fetch", "k", [target("https://example.com:8443/b", "url", "GET")])).toBe(
			true,
		);
		expect(originGrant.matches("read", "fetch", "k", [target("https://example.com:9443/b", "url", "GET")])).toBe(
			false,
		);
		expect(originGrant.matches("read", "fetch", "k", [target("https://example.com:8443", "host", "GET")])).toBe(
			false,
		);

		const hostGrant = cacheWith("read", [target("https://example.com/a", "host")]);
		expect(hostGrant.matches("read", "fetch", "k", [target("https://example.com:9443/b", "url", "POST")])).toBe(true);
		expect(hostGrant.matches("read", "fetch", "k", [target("http://example.com/b", "url", "GET")])).toBe(false);

		const writeGrant = cacheWith("write", [target("https://example.com/a", "url", "GET")]);
		expect(writeGrant.matches("read", "fetch", "k", [target("https://example.com/a", "url", "GET")])).toBe(true);
		const readGrant = cacheWith("read", [target("https://example.com/a", "url", "GET")]);
		expect(readGrant.matches("write", "fetch", "k", [target("https://example.com/a", "url", "GET")])).toBe(false);
	});

	it("pins session grants to the name operation or one label entry", () => {
		const name = { kind: "session" as const, operation: "name" as const };
		const label = (entryId: string) => ({ kind: "session" as const, operation: "label" as const, entryId });
		const cache = cacheWith("write", [name, label("entry-a")]);
		expect(cache.matches("write", "name", "k", [name])).toBe(true);
		expect(cache.matches("write", "label", "k", [label("entry-a")])).toBe(true);
		expect(cache.matches("write", "label", "k", [label("entry-b")])).toBe(false);

		const readTarget = { kind: "session" as const, operation: "read" as const, customType: "task.run" };
		const readCache = cacheWith("read", [readTarget]);
		expect(readCache.matches("read", "reader", "k", [readTarget])).toBe(false);
	});

	it("covers subagent grants at agent or task scope", () => {
		const digest = `sha256:${"a".repeat(64)}`;
		const other = `sha256:${"b".repeat(64)}`;
		const agentTarget = (agent: string) => ({
			kind: "subagent" as const,
			agent,
			taskDigest: digest,
			scope: "agent" as const,
		});
		const taskTarget = (agent: string, taskDigest: string) => ({
			kind: "subagent" as const,
			agent,
			taskDigest,
			scope: "task" as const,
		});

		const agentGrant = cacheWith("exec", [agentTarget("researcher")]);
		expect(agentGrant.matches("exec", "task", "k", [taskTarget("researcher", digest)])).toBe(true);
		expect(agentGrant.matches("exec", "task", "k", [taskTarget("researcher", other)])).toBe(true);
		expect(agentGrant.matches("exec", "task", "k", [taskTarget("other", digest)])).toBe(false);

		const taskGrant = cacheWith("exec", [taskTarget("researcher", digest)]);
		expect(taskGrant.matches("exec", "task", "k", [taskTarget("researcher", digest)])).toBe(true);
		expect(taskGrant.matches("exec", "task", "k", [taskTarget("researcher", other)])).toBe(false);
		expect(taskGrant.matches("exec", "task", "k", [agentTarget("researcher")])).toBe(false);
	});

	it("stores a pure subagent exec grant as target grants, not an args key", () => {
		const digest = `sha256:${"c".repeat(64)}`;
		const target = { kind: "subagent" as const, agent: "researcher", taskDigest: digest, scope: "task" as const };
		const cache = new ApprovalGrantCache();
		cache.add("exec", "task", "args-one", [target]);
		expect(cache.matches("exec", "task", "args-two", [target])).toBe(true);
	});

	it("stores no session grant for a session.read target", () => {
		const target = { kind: "session" as const, operation: "read" as const, customType: "task.run" };
		const cache = new ApprovalGrantCache();
		cache.add("read", "reader", "k", [target]);
		expect(cache.snapshot()).toEqual([]);
	});

	it("stores no grant for a subagent target outside the exec tier", () => {
		const target = {
			kind: "subagent" as const,
			agent: "researcher",
			taskDigest: `sha256:${"d".repeat(64)}`,
			scope: "task" as const,
		};
		const cache = new ApprovalGrantCache();
		cache.add("write", "task", "k", [target]);
		expect(cache.snapshot()).toEqual([]);
	});
});

describe.skipIf(process.platform !== "win32")("case-insensitive path grants", () => {
	let root: string;
	let cwd: string;
	let agentDir: string;

	beforeEach(() => {
		({ root, cwd, agentDir } = makeDirs("openzen-grant-case-"));
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	function boundaryCache(): ApprovalGrantCache {
		const boundary = new PathBoundary({ workspaceRoots: [cwd], homeDir: agentDir });
		const comparator: PathComparator = {
			samePath: (left, right) => boundary.samePath(left, right),
			isWithin: (parent, path) => boundary.isWithin(parent, path),
			isDirectChild: (parent, path) => boundary.isDirectChild(parent, path),
		};
		return new ApprovalGrantCache(comparator);
	}

	function addPath(cache: ApprovalGrantCache, path: string, scope: "file" | "folder" | "tree"): void {
		cache.add("read", "read", "k", [{ kind: "path", path, scope }]);
	}

	it("covers the same file approved with different case", () => {
		const approved = join(cwd, "Notes", "a.txt");
		const cache = boundaryCache();
		addPath(cache, approved, "file");

		expect(cache.matches("read", "read", "k", [{ kind: "path", path: approved.toLowerCase(), scope: "file" }])).toBe(
			true,
		);
	});

	it("covers a direct child of an approved folder with different case", () => {
		const folder = join(cwd, "Notes");
		const cache = boundaryCache();
		addPath(cache, folder, "folder");

		expect(
			cache.matches("read", "read", "k", [{ kind: "path", path: join(cwd, "notes", "a.txt"), scope: "file" }]),
		).toBe(true);
		expect(
			cache.matches("read", "read", "k", [
				{ kind: "path", path: join(cwd, "notes", "nested", "a.txt"), scope: "file" },
			]),
		).toBe(false);
	});

	it("covers a nested path of an approved tree with different case", () => {
		const folder = join(cwd, "Notes");
		const cache = boundaryCache();
		addPath(cache, folder, "tree");

		expect(
			cache.matches("read", "read", "k", [
				{ kind: "path", path: join(cwd, "notes", "nested", "a.txt"), scope: "file" },
			]),
		).toBe(true);
	});
});
