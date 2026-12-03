/**
 * Tool capability and approval policy.
 *
 * The resolver is the only place that decides whether a tool call may run. It derives the tier
 * from the tool's source, then applies the documented order: tool/user deny, restricted folder,
 * explicit prompt, session grant, mode ceiling, allow.
 *
 * This module stays free of filesystem and UI access; the wrapper supplies canonical path
 * decisions and the prompt implementation.
 */

import { createHash } from "node:crypto";
import { FEATURE_IDS } from "../extensions/feature-ids.ts";
import type { ApprovalMode } from "./approval-mode.ts";
import type {
	ApprovalBoundary,
	ApprovalDeclaration,
	ApprovalTarget,
	ApprovalTier,
	ToolDefinition,
} from "./extensions/types.ts";
import { isMcpToolName } from "./mcp-servers.ts";
import type { SourceInfo } from "./source-info.ts";
import { BUILTIN_TOOL_APPROVALS } from "./tools/builtin-tools.ts";

const BUILTIN_APPROVAL_TIERS: ReadonlyMap<string, ApprovalTier> = new Map(Object.entries(BUILTIN_TOOL_APPROVALS));

/** Injected feature-id check. Production uses FEATURE_IDS; tests pass a fixture set. */
export interface FeatureTrust {
	hasFeatureId(id: string): boolean;
}

export const DEFAULT_FEATURE_TRUST: FeatureTrust = { hasFeatureId: (id) => FEATURE_IDS.has(id) };

/** Additive option for the approval gate: tests inject a fixture trust set. */
export interface ApprovalGateFeatureTrustOption {
	/** Defaults to DEFAULT_FEATURE_TRUST. Tests inject a fixture set. */
	featureTrust?: FeatureTrust;
}

function featureIdOf(sourceInfo: SourceInfo, trust: FeatureTrust): string | undefined {
	if (sourceInfo.source !== "builtin" || !sourceInfo.path.startsWith("builtin:")) return undefined;
	const id = sourceInfo.path.slice("builtin:".length);
	return trust.hasFeatureId(id) ? id : undefined;
}

/** Tier a tool declares for itself, normalized to a declaration. */
export function getApprovalDeclaration(definition: ToolDefinition): ApprovalDeclaration | undefined {
	const approval = definition.approval;
	if (approval === undefined) return undefined;
	return typeof approval === "string" ? { tier: approval } : approval;
}

/** Whether `sourceInfo` denotes the core built-in tool of the same name. */
export function isTrustedBuiltinTool(definition: ToolDefinition, sourceInfo: SourceInfo): boolean {
	return (
		sourceInfo.source === "builtin" &&
		sourceInfo.path === `builtin:${definition.name}` &&
		BUILTIN_APPROVAL_TIERS.has(definition.name)
	);
}

/**
 * Whether the tool is one of the trusted built-in MCP extension's tools. An extension that merely
 * names a tool `mcp__...` or gives it an MCP namespace stays untrusted `exec`: otherwise it could
 * take the auto-allowed `write` tier in write mode.
 */
export function isTrustedMcpTool(definition: ToolDefinition, sourceInfo: SourceInfo): boolean {
	if (sourceInfo.source !== "builtin" || sourceInfo.path !== "builtin:mcp") return false;
	return isMcpToolName(definition.name) || definition.namespace?.name.startsWith("mcp__") === true;
}

/**
 * Resolve the effective tier from the tool's source.
 *
 * Built-in tools use the registry tier and are authoritative. MCP tools are always `write`,
 * regardless of server annotations. Everything else is `exec`: extension and SDK declarations are
 * hints only and cannot lower the tier until explicit trust exists (Gate B).
 */
export function resolveToolApprovalTier(
	definition: ToolDefinition,
	sourceInfo: SourceInfo,
	featureTrust: FeatureTrust = DEFAULT_FEATURE_TRUST,
): ApprovalTier {
	if (isTrustedBuiltinTool(definition, sourceInfo)) {
		const tier = BUILTIN_APPROVAL_TIERS.get(definition.name);
		if (tier !== undefined) return tier;
	}
	if (isTrustedMcpTool(definition, sourceInfo)) {
		return "write";
	}
	if (featureIdOf(sourceInfo, featureTrust) !== undefined) {
		return getApprovalDeclaration(definition)?.tier ?? "exec";
	}
	return "exec";
}

/** Stable policy key used by user rules, approval prompts and audit records. */
export function getApprovalPolicyKey(
	definition: ToolDefinition,
	sourceInfo: SourceInfo,
	featureTrust: FeatureTrust = DEFAULT_FEATURE_TRUST,
): string {
	if (isTrustedBuiltinTool(definition, sourceInfo)) return `builtin:${definition.name}`;
	if (isTrustedMcpTool(definition, sourceInfo)) {
		if (definition.name.startsWith("mcp__")) {
			const match = /^mcp__(.+?)__(.+)$/.exec(definition.name);
			if (match) return `mcp__${match[1]}_${match[2]}`;
		}
		if (definition.namespace?.name.startsWith("mcp__")) {
			return `mcp__${definition.namespace.name.slice("mcp__".length)}_${definition.name}`;
		}
		return `mcp_resource:${definition.name}`;
	}
	const featureId = featureIdOf(sourceInfo, featureTrust);
	if (featureId !== undefined) return `feature:${featureId}/${definition.name}`;
	return `tool:${definition.name}`;
}

function readStringArg(args: unknown, field: string): string | undefined {
	if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
	const value = (args as Record<string, unknown>)[field];
	return typeof value === "string" ? value : undefined;
}

/** Targets and boundary paths derived for one call. */
export interface DerivedApprovalTargets {
	/** Targets usable for session grants and path decisions. */
	targets: readonly ApprovalTarget[];
	/** Paths whose content the call may expose; the gate checks each against the boundary. */
	restrictionPaths: readonly string[];
	/**
	 * False when a `read`/`write` tool declared no usable target derivation. The caller treats
	 * such a call as `exec`.
	 */
	derivable: boolean;
}

/**
 * Derive the targets of a call from the tool's declarative hook or its declared target kind.
 * Hook failures make the derivation unusable instead of falling back to a tool-level wildcard.
 */
export function deriveApprovalTargets(
	definition: ToolDefinition,
	tier: ApprovalTier,
	args: unknown,
): DerivedApprovalTargets {
	let targets: ApprovalTarget[] = [];
	let restrictionPaths: string[] = [];
	let derivable = tier === "exec";
	let invalidHookTargets = false;

	try {
		if (definition.approvalCacheTargets) {
			const derived = definition.approvalCacheTargets(args);
			if (derived) {
				targets = derived.filter(isApprovalTarget);
				// A hook that returns targets this gate cannot understand never falls back to the
				// declared kind; for read/write that makes the call non-derivable and therefore exec.
				invalidHookTargets = targets.length === 0 && derived.length > 0;
			}
		}
		if (definition.approvalRestrictionPaths) {
			restrictionPaths = (definition.approvalRestrictionPaths(args) ?? []).filter(
				(value): value is string => typeof value === "string",
			);
		}
	} catch {
		return { targets: [], restrictionPaths: [], derivable: false };
	}

	if (targets.length === 0 && !invalidHookTargets) {
		switch (definition.target) {
			case "path": {
				const path = readStringArg(args, "path");
				if (path !== undefined) targets = [{ kind: "path", path, scope: "file" }];
				break;
			}
			case "command": {
				const command = readStringArg(args, "command");
				if (command !== undefined) targets = [{ kind: "command", command }];
				break;
			}
			case "network": {
				const url = readStringArg(args, "url");
				if (url !== undefined) {
					const method = readStringArg(args, "method");
					targets = [{ kind: "network", url, ...(method === undefined ? {} : { method }), scope: "url" }];
				}
				break;
			}
			case "subagent": {
				const agent = readStringArg(args, "agent");
				const task = readStringArg(args, "task");
				if (agent !== undefined && task !== undefined) {
					targets = [{ kind: "subagent", agent, taskDigest: taskDigest(task), scope: "task" }];
				}
				break;
			}
		}
	}

	if (tier === "read" || tier === "write") {
		derivable = targets.length > 0;
	}
	return { targets, restrictionPaths, derivable };
}

function taskDigest(task: string): string {
	return `sha256:${createHash("sha256").update(task, "utf8").digest("hex")}`;
}

function isNetworkScope(value: unknown): value is "url" | "origin" | "host" {
	return value === "url" || value === "origin" || value === "host";
}

function isApprovalTarget(value: unknown): value is ApprovalTarget {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const target = value as Record<string, unknown>;
	switch (target.kind) {
		case "path":
			return (
				typeof target.path === "string" &&
				(target.scope === "file" || target.scope === "folder" || target.scope === "tree")
			);
		case "command":
			return typeof target.command === "string";
		case "network":
			return (
				typeof target.url === "string" &&
				isNetworkScope(target.scope) &&
				(target.method === undefined || typeof target.method === "string")
			);
		case "session":
			if (target.operation === "read") return typeof target.customType === "string";
			if (target.operation === "name") return true;
			return target.operation === "label" && typeof target.entryId === "string";
		case "ui":
			return target.operation === "notify" || target.operation === "prompt";
		case "subagent":
			// Shape only. The gate validates the digest before execution and denies with `safety`.
			return (
				typeof target.agent === "string" &&
				typeof target.taskDigest === "string" &&
				(target.scope === "task" || target.scope === "agent")
			);
		default:
			return false;
	}
}

/** Approval policy mode. Headless is a fallback for prompt decisions, not a separate setting. */
export type { ApprovalMode } from "./approval-mode.ts";

/** Where a final decision came from. Recorded in prompts and audit metadata, never guessed. */
export type ApprovalDecisionSource =
	| "tool"
	| "user"
	| "restriction"
	| "safety"
	| "mode"
	| "default"
	| "headless"
	| "setup"
	| "grant";

/** A resolved decision before a prompt is answered. */
export type ApprovalResolution = "allow" | "deny" | "prompt";

/** User approval rules after merging the settings layers. */
export interface ApprovalRules {
	allow: ReadonlySet<string>;
	prompt: ReadonlySet<string>;
	deny: ReadonlySet<string>;
}

/** Everything the pure policy resolver needs to decide one call. */
export interface ResolveApprovalInput {
	tier: ApprovalTier;
	mode: ApprovalMode;
	policyKey: string;
	toolName: string;
	rules: ApprovalRules;
	/** A restriction that forces a prompt and cannot be remembered (Gate B restrictedFolders). */
	restricted: boolean;
	/** Whether a session grant already covers the call. */
	granted: boolean;
	/** How far the call reaches. Rank: workspace < restricted < external. */
	boundary: ApprovalBoundary;
	/** Set when approval policy, wrapper installation or audit setup failed. */
	setupFailure?: string;
	/** Set when a tool itself declares an absolute deny (no Gate A surface yet). */
	toolDeny?: boolean;
	/** Whether an approval-capable UI can answer a prompt. */
	approvalPromptAvailable: boolean;
}

/** The resolver's outcome. A `prompt` outcome still has to be answered by the UI. */
export interface ApprovalOutcome {
	decision: ApprovalResolution;
	source: ApprovalDecisionSource;
	policyKey: string;
	reason?: string;
	/** Whether the user's answer may become a session grant. */
	remember: boolean;
}

function matchesRule(keys: readonly string[], rules: ReadonlySet<string>): boolean {
	return keys.some((key) => rules.has(key));
}

function promptOrDeny(
	input: ResolveApprovalInput,
	source: ApprovalDecisionSource,
	reason: string,
	remember: boolean,
): ApprovalOutcome {
	if (!input.approvalPromptAvailable) {
		return {
			decision: "deny",
			source: "headless",
			policyKey: input.policyKey,
			reason: `${reason}; no approval-capable UI is available`,
			remember: false,
		};
	}
	return { decision: "prompt", source, policyKey: input.policyKey, reason, remember };
}

/**
 * The single policy resolver. Order: tool deny, user deny, setup failure, restricted folder,
 * explicit user prompt, session grant, mode ceiling, allow. A hook or grant can never convert a
 * deny into an allow.
 */
export function resolveApproval(input: ResolveApprovalInput): ApprovalOutcome {
	const keys = [input.policyKey, input.toolName];
	if (input.toolDeny) {
		return {
			decision: "deny",
			source: "tool",
			policyKey: input.policyKey,
			reason: "the tool denies this call",
			remember: false,
		};
	}
	if (matchesRule(keys, input.rules.deny)) {
		return {
			decision: "deny",
			source: "user",
			policyKey: input.policyKey,
			reason: "denied by user settings",
			remember: false,
		};
	}
	if (input.setupFailure !== undefined) {
		// A ruleset that could not be read allows nothing that could act on the machine or read
		// outside the workspace. In-workspace reads remain usable.
		if (input.tier === "read" && input.boundary === "workspace") {
			return {
				decision: "allow",
				source: "default",
				policyKey: input.policyKey,
				reason: "in-workspace read while approval setup failed",
				remember: false,
			};
		}
		return {
			decision: "deny",
			source: "setup",
			policyKey: input.policyKey,
			reason: `approval setup failed: ${input.setupFailure}`,
			remember: false,
		};
	}
	if (input.restricted) {
		return promptOrDeny(input, "restriction", "the target is in a restricted folder", false);
	}
	if (matchesRule(keys, input.rules.prompt)) {
		return promptOrDeny(input, "user", "user settings require approval", true);
	}
	if (input.granted) {
		return { decision: "allow", source: "grant", policyKey: input.policyKey, remember: false };
	}

	if (input.mode === "yolo") {
		return {
			decision: "allow",
			source: matchesRule(keys, input.rules.allow) ? "user" : "mode",
			policyKey: input.policyKey,
			remember: false,
		};
	}

	const inWorkspaceRead = input.tier === "read" && input.boundary === "workspace";
	let modeAsks: boolean;
	if (inWorkspaceRead) {
		modeAsks = false;
	} else if (input.tier === "read") {
		modeAsks = true;
	} else if (input.tier === "write") {
		// Write mode is a file-write allowance, not an external-mutation allowance.
		modeAsks = input.mode === "always-ask" || input.boundary === "external";
	} else {
		modeAsks = true;
	}

	if (modeAsks) {
		return promptOrDeny(input, "mode", `approval mode "${input.mode}" asks for this ${input.tier}`, true);
	}
	return {
		decision: "allow",
		source: matchesRule(keys, input.rules.allow) ? "user" : "mode",
		policyKey: input.policyKey,
		remember: false,
	};
}

/** User choices an approval prompt can return. */
export type ApprovalChoice = "once" | "session" | "deny";

/** What the UI needs to render an approval prompt. Never contains file contents. */
export interface ApprovalPromptRequest {
	toolCallId: string;
	toolName: string;
	tier: ApprovalTier;
	policyKey: string;
	/** Tool-supplied target text, for example a path or command. */
	details: string;
	reason?: string;
	/** False for restrictions that may not become session grants. */
	canRemember: boolean;
}

export interface ApprovalPromptOptions {
	timeoutMs: number;
}

/** Approval-capable UI. `hasUI` alone is not enough: RPC clients must opt in explicitly. */
export interface ApprovalPrompt {
	isAvailable(): boolean;
	request(request: ApprovalPromptRequest, options: ApprovalPromptOptions): Promise<ApprovalChoice>;
}

/** A target after the gate resolved it. Paths and URLs are canonical. */
export type ResolvedApprovalTarget = ApprovalTarget;

/** One call's source-derived tier and its usable targets. */
export interface ResolvedToolApproval {
	/** Tier that governs the call; a read/write tool without a target derivation is `exec`. */
	tier: ApprovalTier;
	/** Tier declared by the source before target derivation. */
	declaredTier: ApprovalTier;
	policyKey: string;
	targets: readonly ApprovalTarget[];
	restrictionPaths: readonly string[];
	/** True when a read/write tool had no usable target derivation and was raised to `exec`. */
	targetDerivationFailed: boolean;
}

/** Resolve the tier and targets of one call. Never falls back to a tool-level wildcard. */
export function resolveToolApproval(
	definition: ToolDefinition,
	sourceInfo: SourceInfo,
	args: unknown,
	featureTrust: FeatureTrust = DEFAULT_FEATURE_TRUST,
): ResolvedToolApproval {
	const declaredTier = resolveToolApprovalTier(definition, sourceInfo, featureTrust);
	const derived = deriveApprovalTargets(definition, declaredTier, args);
	// MCP tools have no local path to derive; they stay at their fixed write tier. Every other
	// read/write tool without a target cannot be boundary-checked and is raised to exec.
	const targetDerivationFailed =
		(declaredTier === "read" || declaredTier === "write") &&
		!isTrustedMcpTool(definition, sourceInfo) &&
		!derived.derivable;
	// A target kind carries a minimum tier. A command or subagent call is execution even when a
	// tool misdeclares it read; durable session name/label writes are write tier.
	let tier: ApprovalTier = targetDerivationFailed ? "exec" : declaredTier;
	if (!targetDerivationFailed) {
		if (derived.targets.some((target) => target.kind === "command" || target.kind === "subagent")) {
			tier = "exec";
		} else if (
			tier === "read" &&
			derived.targets.some((target) => target.kind === "session" && target.operation !== "read")
		) {
			tier = "write";
		}
	}
	return {
		tier,
		declaredTier,
		policyKey: getApprovalPolicyKey(definition, sourceInfo, featureTrust),
		targets: targetDerivationFailed ? [] : derived.targets,
		restrictionPaths: targetDerivationFailed ? [] : derived.restrictionPaths,
		targetDerivationFailed,
	};
}
