/**
 * Session-scoped approval grants. Gate A keeps them in memory only; the persistent cache is
 * Gate B.
 *
 * Grants are capability-pinned:
 * - a `write` grant covers `read`, never the reverse;
 * - a file grant covers one canonical path;
 * - a folder grant covers the folder and its direct children only;
 * - a tree grant covers a whole subtree and is required for searches;
 * - an exec grant binds the exact tool and canonical argument hash, never a prefix.
 */

import { sep } from "node:path";
import type { ApprovalTier } from "./extensions/types.ts";

/** A target after the gate resolved it against the session path boundary. */
export type ResolvedApprovalTarget =
	| { kind: "path"; path: string; scope: "file" | "folder" | "tree" }
	| { kind: "command"; command: string };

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

type Grant = PathGrant | ExecGrant;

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

function capabilityCovers(grant: PathGrant["capability"], required: ApprovalTier): boolean {
	return grant === required || (grant === "write" && required === "read");
}

function pathGrantCovers(
	grant: PathGrant,
	target: Extract<ResolvedApprovalTarget, { kind: "path" }>,
	required: ApprovalTier,
): boolean {
	if (!capabilityCovers(grant.capability, required)) return false;
	switch (target.scope) {
		case "file":
			if (grant.scope === "file") return grant.path === target.path;
			if (grant.scope === "folder") return isDirectChild(grant.path, target.path);
			return isWithin(grant.path, target.path);
		case "folder":
			if (grant.scope === "folder") return grant.path === target.path;
			return grant.scope === "tree" && isWithin(grant.path, target.path);
		case "tree":
			return grant.scope === "tree" && isWithin(grant.path, target.path);
	}
}

/** In-memory grants for one session. */
export class ApprovalGrantCache {
	private readonly grants: Grant[] = [];

	/** Add grants for one approved call. Restricted folders pass `remember: false`. */
	add(tier: ApprovalTier, toolName: string, argsKey: string, targets: readonly ResolvedApprovalTarget[]): void {
		if (tier === "exec") {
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
			if (target.kind !== "path") continue;
			if (
				this.grants.some(
					(grant) =>
						grant.kind === "path" &&
						grant.capability === tier &&
						grant.path === target.path &&
						grant.scope === target.scope,
				)
			) {
				continue;
			}
			this.grants.push({ kind: "path", capability: tier, path: target.path, scope: target.scope });
		}
	}

	/** Whether an existing grant covers this exact call. */
	matches(tier: ApprovalTier, toolName: string, argsKey: string, targets: readonly ResolvedApprovalTarget[]): boolean {
		if (tier === "exec") {
			return this.grants.some(
				(grant) => grant.kind === "exec" && grant.toolName === toolName && grant.argsKey === argsKey,
			);
		}
		const pathTargets = targets.filter(
			(target): target is Extract<ResolvedApprovalTarget, { kind: "path" }> => target.kind === "path",
		);
		if (pathTargets.length === 0) return false;
		return pathTargets.every((target) =>
			this.grants.some((grant) => grant.kind === "path" && pathGrantCovers(grant, target, tier)),
		);
	}

	clear(): void {
		this.grants.length = 0;
	}

	/** Test-only snapshot of the stored grants. */
	snapshot(): readonly Grant[] {
		return this.grants.map((grant) => ({ ...grant }));
	}
}
