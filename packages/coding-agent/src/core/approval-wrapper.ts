/**
 * The one approval gate around every registered tool.
 *
 * The wrapper is installed at `_toolRegistry`, after built-in tools, SDK overrides and extension
 * tools are merged. Direct calls, codemode scripts and nested `ctx.executeTool()` calls resolve
 * their tools from that registry, so they all pass through here. Extension hooks run before the
 * wrapper; the wrapper derives the target from the final arguments and re-resolves the decision
 * after a hook could have rewritten them.
 */

import { createHash } from "node:crypto";
import type { AgentTool, AgentToolResult } from "@openzenhq/pi-agent-core";
import {
	type ApprovalChoice,
	type ApprovalGateFeatureTrustOption,
	type ApprovalPrompt,
	type ApprovalPromptRequest,
	type ApprovalRules,
	DEFAULT_FEATURE_TRUST,
	type FeatureTrust,
	isTrustedBuiltinTool,
	type ResolvedApprovalTarget,
	resolveApproval,
	resolveToolApproval,
} from "./approval.ts";
import { ApprovalGrantCache, type PathComparator } from "./approval-cache.ts";
import { AuditLog, type AuditRecordInput, digestApprovalTargets } from "./audit.ts";
import type { ApprovalBoundary, ApprovalTarget, ToolDefinition } from "./extensions/types.ts";
import { canonicalizeNetworkUrl, classifyNetworkHost } from "./network-target.ts";
import { PathBoundary } from "./path-boundary.ts";
import type { SettingsManager } from "./settings-manager.ts";
import type { SourceInfo } from "./source-info.ts";
import { resolveReadPathAsync } from "./tools/path-utils.ts";
import { isCodedToolError, toolErrorResult } from "./tools/tool-errors.ts";

export const DEFAULT_APPROVAL_PROMPT_TIMEOUT_MS = 60_000;

/** Registry metadata the gate needs beside the executable tool. */
export interface ApprovalToolEntry {
	definition: ToolDefinition;
	sourceInfo: SourceInfo;
}

export interface ApprovalGateOptions extends ApprovalGateFeatureTrustOption {
	cwd: string;
	sessionId: string;
	agentDir: string;
	settingsManager: SettingsManager;
	/** Read at call time so bind/reload can swap the prompt implementation. */
	getApprovalPrompt: () => ApprovalPrompt | undefined;
	/** Diagnostic sink for setup and audit failures. */
	onWarning?: (message: string) => void;
	/** Gate B configuration surface; the resolver supports it from Gate A. */
	restrictedFolders?: readonly string[];
	/** Override for the sensitive-path home directory; defaults to the process home. */
	homeDir?: string;
	promptTimeoutMs?: number;
}

interface PreparedCall {
	kind: "prepared";
	tier: ReturnType<typeof resolveToolApproval>["tier"];
	policyKey: string;
	targets: readonly ResolvedApprovalTarget[];
	restrictionPaths: readonly string[];
	boundary: ApprovalBoundary;
	argsKey: string | undefined;
	restricted: boolean;
	/** Canonical path to hand to a trusted built-in path tool instead of the raw argument. */
	executionPath?: string;
	/** Canonical targets and argument hash for the requested/resolved audit pair. */
	auditInput: AuditRecordInput;
}

type PrepareResult =
	| PreparedCall
	| {
			kind: "denied";
			denial: AgentToolResult<unknown>;
			auditInput: AuditRecordInput;
			source: "safety" | "setup";
	  };

/** The wrapper's execution arguments after approval (canonical path for built-in path tools). */
export type AuthorizationResult =
	| { kind: "allowed"; args: unknown }
	| { kind: "denied"; result: AgentToolResult<unknown> };

interface PreparedBase {
	resolved: ReturnType<typeof resolveToolApproval>;
	argsKey: string | undefined;
	mode: string;
	auditInput: AuditRecordInput;
}

function stableJson(value: unknown): string {
	const seen = new WeakSet<object>();
	const encode = (entry: unknown): unknown => {
		if (entry === undefined) return null;
		if (entry === null || typeof entry === "string" || typeof entry === "boolean") return entry;
		if (typeof entry === "number") return Number.isFinite(entry) ? entry : null;
		if (typeof entry === "bigint") return entry.toString();
		if (typeof entry === "function" || typeof entry === "symbol") return null;
		if (typeof entry !== "object") return null;
		if (seen.has(entry)) throw new Error("circular approval argument");
		seen.add(entry);
		if (Array.isArray(entry)) return entry.map(encode);
		const record = entry as Record<string, unknown>;
		const encoded: Record<string, unknown> = {};
		for (const key of Object.keys(record).sort()) {
			if (record[key] === undefined) continue;
			encoded[key] = encode(record[key]);
		}
		return encoded;
	};
	return JSON.stringify(encode(value));
}

function hash(value: string): string {
	return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

/** Marker used by tests and diagnostics to prove a registry tool is wrapped. */
export const APPROVAL_WRAPPED: unique symbol = Symbol("openzen.approval-wrapped");

export type ApprovalWrappedTool = AgentTool & { [APPROVAL_WRAPPED]: true };

function detailsFor(entry: ApprovalToolEntry, args: unknown, targets: readonly ResolvedApprovalTarget[]): string {
	try {
		const details = entry.definition.formatApprovalDetails?.(args);
		if (typeof details === "string" && details.length > 0) {
			return details.length > 4096 ? `${details.slice(0, 4096)}…` : details;
		}
	} catch {
		// Display formatting is not security-critical; fall through to the target/default.
	}
	const networkTargets = targets.filter((target) => target.kind === "network");
	if (networkTargets.length === 1) {
		const target = networkTargets[0];
		if (target) {
			try {
				const url = new URL(target.url);
				// The port is display-only; classification uses the hostname. WHATWG keeps the
				// brackets on an IPv6 hostname, while classifyNetworkHost expects the bare address.
				const host = url.host;
				const hostname = url.hostname;
				const classifiedHost =
					hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
				if (host.length > 0) return `${host} (${classifyNetworkHost(classifiedHost)} host)`;
			} catch {
				// The gate canonicalized the URL; fall through to the policy key if it still fails.
			}
		}
	}
	return entry.definition.approval && typeof entry.definition.approval === "object"
		? (entry.definition.approval.policyKey ?? entry.definition.name)
		: entry.definition.name;
}

function rawResolvedTargets(targets: readonly ApprovalTarget[]): ResolvedApprovalTarget[] {
	return targets.map((target) => {
		switch (target.kind) {
			case "path":
				return { kind: "path", path: target.path, scope: target.scope };
			case "command":
				return { kind: "command", command: target.command };
			case "network":
				return {
					kind: "network",
					url: target.url,
					...(target.method === undefined ? {} : { method: target.method }),
					scope: target.scope,
				};
			case "session":
				if (target.operation === "read") {
					return { kind: "session", operation: "read", customType: target.customType };
				}
				if (target.operation === "name") return { kind: "session", operation: "name" };
				return { kind: "session", operation: "label", entryId: target.entryId };
			case "ui":
				return { kind: "ui", operation: target.operation };
			case "subagent":
				return {
					kind: "subagent",
					agent: target.agent,
					taskDigest: target.taskDigest,
					scope: target.scope,
				};
			default:
				return target;
		}
	});
}

function makeAuditInput(
	sessionId: string,
	entry: ApprovalToolEntry,
	toolCallId: string,
	mode: string,
	tier: ReturnType<typeof resolveToolApproval>["tier"],
	policyKey: string,
	targets: readonly ResolvedApprovalTarget[],
	argsKey: string | undefined,
): AuditRecordInput {
	return {
		sessionId,
		toolCallId,
		toolName: entry.definition.name,
		mode,
		tier,
		policyKey,
		targetDigest: digestApprovalTargets(targets),
		argsHash: argsKey ?? "unavailable",
	};
}

/** Replace only `path` for trusted built-in path tools; leave every other argument untouched. */
function executionArgs(args: unknown, prepared: PreparedCall): unknown {
	if (prepared.executionPath === undefined) return args;
	if (args === null || typeof args !== "object" || Array.isArray(args)) return args;
	return { ...(args as Record<string, unknown>), path: prepared.executionPath };
}

export function sameTargets(
	left: readonly ResolvedApprovalTarget[],
	right: readonly ResolvedApprovalTarget[],
	boundary: PathBoundary,
): boolean {
	if (left.length !== right.length) return false;
	for (let index = 0; index < left.length; index++) {
		const a = left[index];
		const b = right[index];
		if (!a || !b || a.kind !== b.kind) return false;
		switch (a.kind) {
			case "path":
				if (b.kind !== "path" || a.scope !== b.scope || !boundary.samePath(a.path, b.path)) return false;
				break;
			case "command":
				if (b.kind !== "command" || a.command !== b.command) return false;
				break;
			case "network":
				if (b.kind !== "network" || a.scope !== b.scope || a.method !== b.method || a.url !== b.url) {
					return false;
				}
				break;
			case "session":
				if (b.kind !== "session" || a.operation !== b.operation) return false;
				if (a.operation === "read" && b.operation === "read" && a.customType !== b.customType) return false;
				if (a.operation === "label" && b.operation === "label" && a.entryId !== b.entryId) return false;
				break;
			case "ui":
				if (b.kind !== "ui" || a.operation !== b.operation) return false;
				break;
			case "subagent":
				if (b.kind !== "subagent" || a.scope !== b.scope || a.agent !== b.agent || a.taskDigest !== b.taskDigest) {
					return false;
				}
				break;
			default: {
				// A new target kind must be handled above. Runtime data can still carry a kind this
				// build does not know; treat it as different so re-derivation fails closed.
				const unhandled: never = a;
				void unhandled;
				return false;
			}
		}
	}
	return true;
}

function builtinFeatureId(sourceInfo: SourceInfo): string | undefined {
	if (sourceInfo.source !== "builtin" || !sourceInfo.path.startsWith("builtin:")) return undefined;
	const id = sourceInfo.path.slice("builtin:".length);
	return id.length > 0 ? id : undefined;
}

/** One session's approval policy and grants. */
export class ApprovalGate {
	private readonly options: ApprovalGateOptions;
	private readonly featureTrust: FeatureTrust;
	private readonly boundary: PathBoundary | undefined;
	private readonly grants: ApprovalGrantCache;
	private readonly restrictedFolders: readonly string[];
	private readonly promptTimeoutMs: number;
	private audit: AuditLog | undefined;
	private auditFailed = false;
	/** Requested records awaiting a resolved record, keyed by tool call id. */
	private readonly openAudits = new Map<string, AuditRecordInput>();
	/**
	 * Authorizations run in call order. Parallel tool calls must enter the tools' own queues (such
	 * as the per-file mutation queue) in source order; an async canonicalization race must not
	 * reorder them.
	 */
	private authorizationTail: Promise<void> = Promise.resolve();
	private setupFailure: string | undefined;
	private warned = false;

	constructor(options: ApprovalGateOptions) {
		this.options = options;
		this.featureTrust = options.featureTrust ?? DEFAULT_FEATURE_TRUST;
		this.promptTimeoutMs = options.promptTimeoutMs ?? DEFAULT_APPROVAL_PROMPT_TIMEOUT_MS;
		let boundary: PathBoundary | undefined;
		let restricted: string[] = [];
		let setupFailure: string | undefined;
		try {
			const createdBoundary = new PathBoundary({
				workspaceRoots: [options.cwd],
				...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
			});
			restricted = (options.restrictedFolders ?? []).map((folder) =>
				createdBoundary.canonicalizeSync(folder, options.cwd),
			);
			boundary = createdBoundary;
			if (options.settingsManager.hasSettingsLoadFailure()) {
				setupFailure = "approval settings failed to load";
			}
		} catch (error) {
			setupFailure = error instanceof Error ? error.message : String(error);
		}
		this.boundary = boundary;
		const resolvedBoundary = boundary;
		const pathComparator: PathComparator | undefined =
			resolvedBoundary === undefined
				? undefined
				: {
						samePath: (left, right) => resolvedBoundary.samePath(left, right),
						isWithin: (parent, path) => resolvedBoundary.isWithin(parent, path),
						isDirectChild: (parent, path) => resolvedBoundary.isDirectChild(parent, path),
					};
		this.grants = pathComparator === undefined ? new ApprovalGrantCache() : new ApprovalGrantCache(pathComparator);
		this.restrictedFolders = restricted;
		this.setupFailure = setupFailure;
		// Setup failures are sticky for the life of the gate. A later settings reload can recover
		// the manager, but this session keeps denying setup-sensitive calls until a new gate exists.
		if (setupFailure !== undefined) this.warnOnce();
	}

	/**
	 * Open the audit sink on the first decision. A failure is a setup failure: the decision that
	 * discovered it and every later write/exec or outside/sensitive read are denied.
	 */
	private ensureAudit(): void {
		if (this.audit !== undefined || this.auditFailed) return;
		try {
			this.audit = new AuditLog({
				agentDir: this.options.agentDir,
				sessionId: this.options.sessionId,
				onFailure: (message) => this.options.onWarning?.(message),
			});
		} catch (error) {
			this.auditFailed = true;
			this.setupFailure ??= `audit sink unavailable: ${error instanceof Error ? error.message : String(error)}`;
			this.warnOnce();
		}
	}

	private warnOnce(): void {
		if (this.warned) return;
		this.warned = true;
		this.options.onWarning?.(
			`Approval setup failed; write/exec and outside or sensitive reads are denied: ${this.setupFailure}`,
		);
	}

	private requestAudit(input: AuditRecordInput): void {
		this.audit?.requested(input);
		if (this.audit) this.openAudits.set(input.toolCallId, input);
	}

	private resolveAudit(input: AuditRecordInput, decision: "allow" | "deny", source: string): void {
		this.audit?.resolved(input, decision, source);
		this.openAudits.delete(input.toolCallId);
	}

	private getRules(): ApprovalRules {
		const effective = this.options.settingsManager.getApprovalRules();
		const global = this.options.settingsManager.getGlobalApprovalRules();
		const project = this.options.settingsManager.getProjectApprovalRules();
		const allow = new Set<string>();
		const prompt = new Set<string>();
		const deny = new Set<string>();
		for (const [key, rule] of Object.entries(effective)) {
			if (rule === "deny") deny.add(key);
			else if (rule === "prompt") prompt.add(key);
			else allow.add(key);
		}
		// A project allow must not override a deny in any layer.
		for (const rules of [global, project]) {
			for (const [key, rule] of Object.entries(rules)) {
				if (rule === "deny") deny.add(key);
			}
		}
		return { allow, prompt, deny };
	}

	private async prepare(entry: ApprovalToolEntry, base: PreparedBase): Promise<PrepareResult> {
		const { resolved } = base;
		const pathBoundary = this.boundary;
		if (pathBoundary === undefined) {
			return {
				kind: "denied",
				denial: toolErrorResult("permission_denied", "the approval boundary could not be initialized", {
					source: "setup",
					policyKey: resolved.policyKey,
				}),
				auditInput: base.auditInput,
				source: "setup",
			};
		}
		const deny = (message: string): PrepareResult => ({
			kind: "denied",
			denial: toolErrorResult("permission_denied", message, {
				source: "safety",
				policyKey: resolved.policyKey,
			}),
			auditInput: base.auditInput,
			source: "safety",
		});

		const needsPaths = resolved.tier !== "exec";
		const builtinPathTool =
			isTrustedBuiltinTool(entry.definition, entry.sourceInfo) && entry.definition.target === "path";
		const readTool = builtinPathTool && entry.definition.name === "read";
		const targets: ResolvedApprovalTarget[] = [];
		const restrictionPaths: string[] = [];
		let executionPath: string | undefined;
		for (const target of resolved.targets) {
			if (target.kind === "command") {
				targets.push({ kind: "command", command: target.command });
				continue;
			}
			if (target.kind === "path") {
				if (!needsPaths) continue;
				try {
					let candidate = target.path;
					if (readTool) candidate = await resolveReadPathAsync(candidate, this.options.cwd);
					let canonical = await pathBoundary.canonicalize(candidate, this.options.cwd);
					if (readTool) {
						// The read tool resolves one more time if the canonical path is missing. Resolve the
						// same variants here so the approved target is the path the tool actually opens.
						const second = await resolveReadPathAsync(canonical, this.options.cwd);
						if (!pathBoundary.samePath(second, canonical)) {
							canonical = await pathBoundary.canonicalize(second, this.options.cwd);
						}
					}
					targets.push({ kind: "path", path: canonical, scope: target.scope });
					if (builtinPathTool && executionPath === undefined) executionPath = canonical;
				} catch {
					return deny("the target path could not be resolved safely");
				}
				continue;
			}
			if (target.kind === "network") {
				try {
					targets.push({
						kind: "network",
						url: canonicalizeNetworkUrl(target.url, target.scope),
						...(target.method === undefined ? {} : { method: target.method }),
						scope: target.scope,
					});
				} catch {
					return deny("the network target could not be resolved safely");
				}
				continue;
			}
			if (target.kind === "session") {
				if (target.operation === "read") {
					const featureId = builtinFeatureId(entry.sourceInfo);
					if (
						featureId === undefined ||
						!this.featureTrust.hasFeatureId(featureId) ||
						!target.customType.startsWith(`${featureId}.`)
					) {
						return deny("the session target is not owned by this feature");
					}
					targets.push({ kind: "session", operation: "read", customType: target.customType });
				} else if (target.operation === "label") {
					if (target.entryId.length === 0) return deny("the session label target is invalid");
					targets.push({ kind: "session", operation: "label", entryId: target.entryId });
				} else {
					targets.push({ kind: "session", operation: "name" });
				}
				continue;
			}
			if (target.kind === "ui") {
				targets.push({ kind: "ui", operation: target.operation });
				continue;
			}
			if (!/^sha256:[0-9a-f]{64}$/.test(target.taskDigest)) return deny("the subagent target is invalid");
			targets.push({
				kind: "subagent",
				agent: target.agent,
				taskDigest: target.taskDigest,
				scope: target.scope,
			});
		}
		for (const path of resolved.restrictionPaths) {
			if (!needsPaths) continue;
			try {
				restrictionPaths.push(await pathBoundary.canonicalize(path, this.options.cwd));
			} catch {
				return deny("the target path could not be resolved safely");
			}
		}

		let boundary: ApprovalBoundary = "workspace";
		const rank: Record<ApprovalBoundary, number> = { workspace: 0, restricted: 1, external: 2 };
		const raise = (next: ApprovalBoundary) => {
			if (rank[next] > rank[boundary]) boundary = next;
		};
		for (const target of targets) {
			if (target.kind === "network" || target.kind === "subagent") {
				raise("external");
			} else if (target.kind === "path") {
				const classification = pathBoundary.classify(target.path);
				if (!classification.insideWorkspace || classification.sensitive) raise("restricted");
			}
		}
		for (const path of restrictionPaths) {
			const classification = pathBoundary.classify(path);
			if (!classification.insideWorkspace || classification.sensitive) raise("restricted");
		}

		const restrictedHit =
			this.restrictedFolders.length > 0 &&
			(targets.some(
				(target) =>
					target.kind === "path" &&
					this.restrictedFolders.some((folder) => pathBoundary.isWithin(folder, target.path)),
			) ||
				restrictionPaths.some((path) =>
					this.restrictedFolders.some((folder) => pathBoundary.isWithin(folder, path)),
				));

		return {
			kind: "prepared",
			tier: resolved.tier,
			policyKey: resolved.policyKey,
			targets,
			restrictionPaths,
			boundary,
			argsKey: base.argsKey,
			restricted: restrictedHit,
			...(executionPath === undefined ? {} : { executionPath }),
			auditInput: makeAuditInput(
				this.options.sessionId,
				entry,
				base.auditInput.toolCallId,
				base.mode,
				resolved.tier,
				resolved.policyKey,
				targets,
				base.argsKey,
			),
		};
	}

	/**
	 * Decide one call and return the arguments the tool must execute with. Trusted built-in path
	 * tools receive the canonical path the gate approved, not the raw user path.
	 */
	async authorizeCall(
		entry: ApprovalToolEntry,
		toolCallId: string,
		args: unknown,
		signal: AbortSignal | undefined,
	): Promise<AuthorizationResult> {
		const previous = this.authorizationTail;
		let release: () => void = () => {};
		this.authorizationTail = new Promise<void>((resolve) => {
			release = resolve;
		});
		await previous;
		try {
			return await this.authorizeInner(entry, toolCallId, args, signal);
		} catch (error) {
			// Policy evaluation itself failed. Never let that fall through to execution.
			this.setupFailure ??= error instanceof Error ? error.message : String(error);
			this.warnOnce();
			this.writeFallbackAudit(entry, toolCallId, args, "setup");
			return {
				kind: "denied",
				result: toolErrorResult("permission_denied", "approval evaluation failed", {
					source: "setup",
					policyKey: `tool:${entry.definition.name}`,
				}),
			};
		} finally {
			release();
		}
	}

	/** Compatibility decision-only entry point used by policy tests. */
	async authorize(
		entry: ApprovalToolEntry,
		toolCallId: string,
		args: unknown,
		signal: AbortSignal | undefined,
	): Promise<AgentToolResult<unknown> | undefined> {
		const result = await this.authorizeCall(entry, toolCallId, args, signal);
		return result.kind === "denied" ? result.result : undefined;
	}

	/**
	 * Audit a failure that happened before the normal requested/resolved pair was built. The
	 * target digest is empty because the target could not be derived; arguments are still hashed.
	 */
	private writeFallbackAudit(
		entry: ApprovalToolEntry,
		toolCallId: string,
		args: unknown,
		source: "safety" | "setup",
	): void {
		this.ensureAudit();
		if (!this.audit) return;
		let mode = "unknown";
		try {
			mode = this.options.settingsManager.getApprovalMode();
		} catch {
			// The policy is unreadable; record the unknown mode rather than skipping the audit.
		}
		let argsHash = "unavailable";
		try {
			argsHash = hash(stableJson(args));
		} catch {
			// Unrepresentable arguments keep the unavailable marker.
		}
		const input = makeAuditInput(
			this.options.sessionId,
			entry,
			toolCallId,
			mode,
			"exec",
			`tool:${entry.definition.name}`,
			[],
			argsHash,
		);
		const open = this.openAudits.get(toolCallId);
		if (open !== undefined) {
			this.audit.resolved(open, "deny", source);
			this.openAudits.delete(toolCallId);
			return;
		}
		this.audit.requested(input);
		this.audit.resolved(input, "deny", source);
	}

	private async authorizeInner(
		entry: ApprovalToolEntry,
		toolCallId: string,
		args: unknown,
		signal: AbortSignal | undefined,
	): Promise<AuthorizationResult> {
		if (signal?.aborted) {
			return {
				kind: "denied",
				result: toolErrorResult("tool_cancelled", "the tool call was cancelled before approval"),
			};
		}
		// Rules can be reloaded while the session runs; a broken reload fails closed immediately.
		if (this.setupFailure === undefined && this.options.settingsManager.hasSettingsLoadFailure()) {
			this.setupFailure = "approval settings failed to load";
			this.warnOnce();
		}
		this.ensureAudit();
		const resolved = resolveToolApproval(entry.definition, entry.sourceInfo, args, this.featureTrust);
		let argsKey: string | undefined;
		try {
			argsKey = hash(stableJson(args));
		} catch {
			// Unrepresentable arguments cannot match a session grant; a one-off approval still works.
			argsKey = undefined;
		}
		const mode = this.options.settingsManager.getApprovalMode();
		const base: PreparedBase = {
			resolved,
			argsKey,
			mode,
			auditInput: makeAuditInput(
				this.options.sessionId,
				entry,
				toolCallId,
				mode,
				resolved.tier,
				resolved.policyKey,
				rawResolvedTargets(resolved.targets),
				argsKey,
			),
		};
		const prepared = await this.prepare(entry, base);
		if (prepared.kind === "denied") {
			this.requestAudit(prepared.auditInput);
			this.resolveAudit(prepared.auditInput, "deny", prepared.source);
			return { kind: "denied", result: prepared.denial };
		}
		this.requestAudit(prepared.auditInput);

		const prompt = this.options.getApprovalPrompt?.();
		const approvalPromptAvailable = prompt?.isAvailable() === true;
		const granted = this.grants.matches(
			prepared.tier,
			entry.definition.name,
			prepared.argsKey ?? "",
			prepared.targets,
		);

		const outcome = resolveApproval({
			tier: prepared.tier,
			mode,
			policyKey: prepared.policyKey,
			toolName: entry.definition.name,
			rules: this.getRules(),
			restricted: prepared.restricted,
			granted,
			boundary: prepared.boundary,
			setupFailure: this.setupFailure,
			approvalPromptAvailable,
		});

		if (outcome.decision === "deny") {
			this.resolveAudit(prepared.auditInput, "deny", outcome.source);
			return {
				kind: "denied",
				result: toolErrorResult("permission_denied", outcome.reason ?? "the call was denied", {
					source: outcome.source,
					policyKey: outcome.policyKey,
				}),
			};
		}
		if (outcome.decision === "allow") {
			this.resolveAudit(prepared.auditInput, "allow", outcome.source);
			return { kind: "allowed", args: executionArgs(args, prepared) };
		}

		if (!prompt || !approvalPromptAvailable) {
			this.resolveAudit(prepared.auditInput, "deny", "headless");
			return {
				kind: "denied",
				result: toolErrorResult("permission_denied", "no approval-capable UI is available", {
					source: "headless",
					policyKey: outcome.policyKey,
				}),
			};
		}

		const request: ApprovalPromptRequest = {
			toolCallId,
			toolName: entry.definition.name,
			tier: prepared.tier,
			policyKey: outcome.policyKey,
			details: detailsFor(entry, args, prepared.targets),
			...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
			canRemember: outcome.remember,
		};
		const choice = await this.ask(prompt, request, signal);
		if (choice.aborted) {
			this.resolveAudit(prepared.auditInput, "deny", "safety");
			return {
				kind: "denied",
				result: toolErrorResult("tool_cancelled", "the tool call was cancelled while waiting for approval"),
			};
		}
		if (choice.choice === "deny") {
			const source = choice.timedOut || choice.failed ? "safety" : "user";
			const message = choice.timedOut
				? "the approval prompt timed out"
				: choice.failed
					? "the approval prompt failed"
					: "the call was denied at the approval prompt";
			this.resolveAudit(prepared.auditInput, "deny", source);
			return {
				kind: "denied",
				result: toolErrorResult("permission_denied", message, { source, policyKey: outcome.policyKey }),
			};
		}
		if (signal?.aborted) {
			this.resolveAudit(prepared.auditInput, "deny", "safety");
			return {
				kind: "denied",
				result: toolErrorResult("tool_cancelled", "the tool call was cancelled while waiting for approval"),
			};
		}

		// The approved target must still be the executed target. Re-derive and compare before
		// handing control to the tool; a hook may have changed a target while the prompt was open.
		const after = await this.prepare(entry, {
			...base,
			resolved: resolveToolApproval(entry.definition, entry.sourceInfo, args, this.featureTrust),
		});
		if (after.kind === "denied") {
			this.resolveAudit(prepared.auditInput, "deny", "safety");
			return { kind: "denied", result: after.denial };
		}
		if (
			this.boundary !== undefined &&
			(!sameTargets(prepared.targets, after.targets, this.boundary) ||
				prepared.restrictionPaths.length !== after.restrictionPaths.length ||
				prepared.restrictionPaths.some((path, index) => {
					const next = after.restrictionPaths[index];
					return next === undefined || !this.boundary?.samePath(path, next);
				}) ||
				prepared.boundary !== after.boundary ||
				(prepared.executionPath !== undefined &&
					after.executionPath !== undefined &&
					!this.boundary.samePath(prepared.executionPath, after.executionPath)))
		) {
			this.resolveAudit(prepared.auditInput, "deny", "safety");
			return {
				kind: "denied",
				result: toolErrorResult("permission_denied", "the approved target changed before execution", {
					source: "safety",
					policyKey: outcome.policyKey,
				}),
			};
		}

		const pureSubagent =
			after.targets.some((target) => target.kind === "subagent") &&
			after.targets.every((target) => target.kind === "subagent" || target.kind === "ui");
		if (
			choice.choice === "session" &&
			outcome.remember &&
			(after.argsKey !== undefined || after.tier !== "exec" || pureSubagent)
		) {
			this.grants.add(after.tier, entry.definition.name, after.argsKey ?? "", after.targets);
		}
		this.resolveAudit(prepared.auditInput, "allow", "user");
		return { kind: "allowed", args: executionArgs(args, after) };
	}

	/** Close the audit descriptor when the session is disposed. */
	dispose(): void {
		this.audit?.close();
	}

	private ask(
		prompt: ApprovalPrompt,
		request: ApprovalPromptRequest,
		signal: AbortSignal | undefined,
	): Promise<{ choice: ApprovalChoice; timedOut: boolean; aborted: boolean; failed: boolean }> {
		return new Promise((resolve) => {
			let settled = false;
			let timedOut = false;
			let aborted = false;
			let failed = false;
			const finish = (choice: ApprovalChoice) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				signal?.removeEventListener("abort", onAbort);
				resolve({ choice, timedOut, aborted, failed });
			};
			const onAbort = () => {
				aborted = true;
				finish("deny");
			};
			const timer = setTimeout(() => {
				timedOut = true;
				finish("deny");
			}, this.promptTimeoutMs);
			if (signal) {
				if (signal.aborted) {
					onAbort();
					return;
				}
				signal.addEventListener("abort", onAbort, { once: true });
			}
			void Promise.resolve()
				.then(() => prompt.request(request, { timeoutMs: this.promptTimeoutMs }))
				.then(
					(choice) => finish(choice),
					() => {
						failed = true;
						finish("deny");
					},
				);
		});
	}

	clearGrants(): void {
		this.grants.clear();
	}
}

/** Wrap one registry tool with the gate. The tool executes only after authorization. */
export function wrapToolWithApproval(
	tool: AgentTool,
	entry: ApprovalToolEntry,
	gate: ApprovalGate,
): ApprovalWrappedTool {
	return {
		...tool,
		[APPROVAL_WRAPPED]: true,
		execute: async (toolCallId, params, signal, onUpdate) => {
			const authorization = await gate.authorizeCall(entry, toolCallId, params, signal);
			if (authorization.kind === "denied") return authorization.result;
			try {
				return await tool.execute(toolCallId, authorization.args, signal, onUpdate);
			} catch (error) {
				if (isCodedToolError(error)) return toolErrorResult(error.code, error.message, error.toolError);
				throw error;
			}
		},
	};
}

/** Deny a call when the wrapper itself could not be installed. */
export function createSetupDenialTool(
	tool: AgentTool,
	reason: string,
	onWarning?: (message: string) => void,
): ApprovalWrappedTool {
	onWarning?.(`Failed to install the approval wrapper for ${tool.name}: ${reason}`);
	const denial = (): AgentToolResult<unknown> =>
		toolErrorResult("permission_denied", `approval wrapper installation failed: ${reason}`, {
			source: "setup",
			policyKey: `tool:${tool.name}`,
		});
	return { ...tool, [APPROVAL_WRAPPED]: true, execute: async () => denial() };
}
