/**
 * Session-scoped approval grants. Gate A keeps them in memory only; the persistent cache is
 * Gate B.
 *
 * Grants are capability-pinned:
 * - a `write` grant covers `read`, never the reverse;
 * - a file grant covers one canonical path;
 * - a folder grant covers the folder and its direct children only;
 * - a tree grant covers a whole subtree and is required for searches;
 * - an exec grant binds the exact tool and canonical argument hash, never a prefix;
 * - a network grant covers exactly its scope, method, and canonical URL unit;
 * - a subagent grant covers one agent, at task or agent scope;
 * - a session grant covers only the name operation or one label entry.
 */

import { sep } from "node:path";
import type { ResolvedApprovalTarget } from "./approval.ts";
import type { ApprovalTier } from "./extensions/types.ts";

interface PathGrant {
	kind: "path";
	capability: "read" | "write";
	path: string;
	scope: "file" | "folder" | "tree";
}

interface ExecGrant {
	kind: "exec";
	toolName: string;
	argsKey: string;
}

interface NetworkGrant {
	kind: "network";
	capability: "read" | "write";
	url: string;
	method?: string;
	scope: "url" | "origin" | "host";
}

type SessionGrant = { kind: "session"; operation: "name" } | { kind: "session"; operation: "label"; entryId: string };

interface SubagentGrant {
	kind: "subagent";
	agent: string;
	taskDigest?: string;
	scope: "task" | "agent";
}

type Grant = PathGrant | ExecGrant | NetworkGrant | SessionGrant | SubagentGrant;

type PathTarget = Extract<ResolvedApprovalTarget, { kind: "path" }>;
type NetworkTarget = Extract<ResolvedApprovalTarget, { kind: "network" }>;
type SubagentTarget = Extract<ResolvedApprovalTarget, { kind: "subagent" }>;

function isWithin(root: string, path: string): boolean {
	if (path === root) return true;
	const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
	return path.startsWith(prefix);
}

function isDirectChild(parent: string, path: string): boolean {
	const prefix = parent.endsWith(sep) ? parent : `${parent}${sep}`;
	if (!path.startsWith(prefix)) return false;
	const rest = path.slice(prefix.length);
	return rest.length > 0 && !rest.includes(sep);
}

/**
 * Path comparison for grants. A session supplies the workspace boundary's comparator so grant
 * checks follow the volume's case behavior; without a boundary the comparison is exact string
 * equality and never lowercases a path.
 */
export interface PathComparator {
	samePath(left: string, right: string): boolean;
	isWithin(parent: string, path: string): boolean;
	isDirectChild(parent: string, path: string): boolean;
}

const stringPathComparator: PathComparator = {
	samePath: (left, right) => left === right,
	isWithin,
	isDirectChild,
};

function capabilityCovers(grant: "read" | "write", required: ApprovalTier): boolean {
	return grant === required || (grant === "write" && required === "read");
}

function pathGrantCovers(grant: PathGrant, target: PathTarget, required: ApprovalTier, paths: PathComparator): boolean {
	if (!capabilityCovers(grant.capability, required)) return false;
	switch (target.scope) {
		case "file":
			if (grant.scope === "file") return paths.samePath(grant.path, target.path);
			if (grant.scope === "folder") return paths.isDirectChild(grant.path, target.path);
			return paths.isWithin(grant.path, target.path);
		case "folder":
			if (grant.scope === "folder") return paths.samePath(grant.path, target.path);
			return grant.scope === "tree" && paths.isWithin(grant.path, target.path);
		case "tree":
			return grant.scope === "tree" && paths.isWithin(grant.path, target.path);
	}
}

function networkGrantCovers(grant: NetworkGrant, target: NetworkTarget, required: ApprovalTier): boolean {
	if (!capabilityCovers(grant.capability, required)) return false;
	// A method-specific grant never covers another method. A method-less grant approved the
	// method-less target the tool declared, so it covers any method.
	if (grant.method !== undefined && grant.method !== target.method) return false;
	if (grant.scope === "url") return target.scope === "url" && grant.url === target.url;
	// Scope order is url < origin < host. A narrower grant never covers a broader target.
	let grantUrl: URL;
	let targetUrl: URL;
	try {
		grantUrl = new URL(grant.url);
		targetUrl = new URL(target.url);
	} catch {
		return false;
	}
	// Origin and host matching never crosses schemes.
	if (grantUrl.protocol !== targetUrl.protocol) return false;
	if (grant.scope === "origin") return target.scope !== "host" && grantUrl.origin === targetUrl.origin;
	return grantUrl.hostname === targetUrl.hostname;
}

function subagentGrantCovers(grant: SubagentGrant, target: SubagentTarget): boolean {
	if (grant.agent !== target.agent) return false;
	if (target.scope === "agent") return grant.scope === "agent";
	return grant.scope === "agent" || grant.taskDigest === target.taskDigest;
}

function isSubagentTarget(target: ResolvedApprovalTarget): target is SubagentTarget {
	return target.kind === "subagent";
}

function grantCovers(grant: Grant, target: ResolvedApprovalTarget, tier: ApprovalTier, paths: PathComparator): boolean {
	switch (target.kind) {
		case "path":
			return grant.kind === "path" && pathGrantCovers(grant, target, tier, paths);
		case "network":
			return grant.kind === "network" && networkGrantCovers(grant, target, tier);
		case "session":
			if (target.operation === "read") return false;
			if (target.operation === "name") return grant.kind === "session" && grant.operation === "name";
			return grant.kind === "session" && grant.operation === "label" && grant.entryId === target.entryId;
		case "command":
		case "ui":
		case "subagent":
			return false;
	}
}

/** In-memory grants for one session. */
export class ApprovalGrantCache {
	private readonly grants: Grant[] = [];
	private readonly paths: PathComparator;

	constructor(paths: PathComparator = stringPathComparator) {
		this.paths = paths;
	}

	/** Add grants for one approved call. Restricted folders pass `remember: false`. */
	add(tier: ApprovalTier, toolName: string, argsKey: string, targets: readonly ResolvedApprovalTarget[]): void {
		if (tier === "exec") {
			const nonUi = targets.filter((target) => target.kind !== "ui");
			if (nonUi.length > 0 && nonUi.every(isSubagentTarget)) {
				for (const target of nonUi) this.addSubagent(target);
				return;
			}
			if (
				!this.grants.some(
					(grant) => grant.kind === "exec" && grant.toolName === toolName && grant.argsKey === argsKey,
				)
			) {
				this.grants.push({ kind: "exec", toolName, argsKey });
			}
			return;
		}
		for (const target of targets) {
			if (target.kind === "path") {
				this.addPath(tier, target);
			} else if (target.kind === "network") {
				this.addNetwork(tier, target);
			} else if (target.kind === "session" && target.operation !== "read") {
				this.addSession(target);
			}
		}
	}

	/** Whether an existing grant covers this exact call. */
	matches(tier: ApprovalTier, toolName: string, argsKey: string, targets: readonly ResolvedApprovalTarget[]): boolean {
		if (tier === "exec") {
			const nonUi = targets.filter((target) => target.kind !== "ui");
			if (nonUi.length > 0 && nonUi.every(isSubagentTarget)) {
				return nonUi.every((target) =>
					this.grants.some((grant) => grant.kind === "subagent" && subagentGrantCovers(grant, target)),
				);
			}
			return this.grants.some(
				(grant) => grant.kind === "exec" && grant.toolName === toolName && grant.argsKey === argsKey,
			);
		}
		const grantable = targets.filter(
			(target) =>
				target.kind === "path" ||
				target.kind === "network" ||
				(target.kind === "session" && target.operation !== "read"),
		);
		if (grantable.length === 0) return false;
		return grantable.every((target) => this.grants.some((grant) => grantCovers(grant, target, tier, this.paths)));
	}

	clear(): void {
		this.grants.length = 0;
	}

	/** Test-only snapshot of the stored grants. */
	snapshot(): readonly Grant[] {
		return this.grants.map((grant) => ({ ...grant }));
	}

	private addPath(capability: "read" | "write", target: PathTarget): void {
		if (
			this.grants.some(
				(grant) =>
					grant.kind === "path" &&
					grant.capability === capability &&
					this.paths.samePath(grant.path, target.path) &&
					grant.scope === target.scope,
			)
		) {
			return;
		}
		this.grants.push({ kind: "path", capability, path: target.path, scope: target.scope });
	}

	private addNetwork(capability: "read" | "write", target: NetworkTarget): void {
		if (
			this.grants.some(
				(grant) =>
					grant.kind === "network" &&
					grant.capability === capability &&
					grant.url === target.url &&
					grant.method === target.method &&
					grant.scope === target.scope,
			)
		) {
			return;
		}
		this.grants.push({
			kind: "network",
			capability,
			url: target.url,
			...(target.method === undefined ? {} : { method: target.method }),
			scope: target.scope,
		});
	}

	private addSession(target: Extract<ResolvedApprovalTarget, { kind: "session" }>): void {
		if (target.operation === "name") {
			if (!this.grants.some((grant) => grant.kind === "session" && grant.operation === "name")) {
				this.grants.push({ kind: "session", operation: "name" });
			}
			return;
		}
		if (target.operation !== "label") return;
		if (
			!this.grants.some(
				(grant) => grant.kind === "session" && grant.operation === "label" && grant.entryId === target.entryId,
			)
		) {
			this.grants.push({ kind: "session", operation: "label", entryId: target.entryId });
		}
	}

	private addSubagent(target: SubagentTarget): void {
		if (
			this.grants.some(
				(grant) =>
					grant.kind === "subagent" &&
					grant.agent === target.agent &&
					grant.scope === target.scope &&
					grant.taskDigest === (target.scope === "task" ? target.taskDigest : undefined),
			)
		) {
			return;
		}
		this.grants.push({
			kind: "subagent",
			agent: target.agent,
			...(target.scope === "task" ? { taskDigest: target.taskDigest } : {}),
			scope: target.scope,
		});
	}
}
