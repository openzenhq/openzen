/**
 * Append-only approval audit log.
 *
 * One file per session under `<agentDir>/audit/`, opened with O_APPEND and written one complete
 * record per call. Two sessions therefore never interleave, and deleting a session file does not
 * delete its approval evidence. Records contain metadata and digests only: never arguments, file
 * paths, commands or file contents.
 */

import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { ResolvedApprovalTarget } from "./approval.ts";
import type { ApprovalTier } from "./extensions/types.ts";

export type AuditPhase = "requested" | "resolved";
export type AuditDecision = "allow" | "deny";

export interface ApprovalAuditEntry {
	phase: AuditPhase;
	sessionId: string;
	toolCallId: string;
	toolName: string;
	mode: string;
	tier: ApprovalTier;
	policyKey: string;
	targetDigest: string;
	argsHash: string;
	timestamp: string;
	/** Resolved records only. */
	decision?: AuditDecision;
	/** Resolved records only: the decision source from the resolver. */
	source?: string;
}

export interface AuditRecordInput {
	sessionId: string;
	toolCallId: string;
	toolName: string;
	mode: string;
	tier: ApprovalTier;
	policyKey: string;
	targetDigest: string;
	argsHash: string;
}

function digest(value: string): string {
	return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function targetDescriptor(target: ResolvedApprovalTarget): string {
	switch (target.kind) {
		case "path":
			return `path:${target.scope}:${target.path}`;
		case "command":
			return `command:${target.command}`;
		case "network":
			return `network:${target.scope}:${target.method ?? ""}:${target.url}`;
		case "session":
			return `session:${target.operation}:${target.operation === "read" ? target.customType : ""}:${
				target.operation === "label" ? target.entryId : ""
			}`;
		case "ui":
			return `ui:${target.operation}`;
		case "subagent":
			return `subagent:${target.scope}:${target.agent}:${target.taskDigest}`;
	}
}

/** Digest of canonical target descriptors; never the targets themselves. */
export function digestApprovalTargets(targets: readonly ResolvedApprovalTarget[]): string {
	if (targets.length === 0) return digest("");
	const descriptors = targets.map(targetDescriptor).sort();
	return digest(descriptors.join("\n"));
}

/** Audit file for a session. The session id is sanitized and disambiguated by a short hash. */
export function getAuditLogPath(agentDir: string, sessionId: string): string {
	const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80) || "session";
	const suffix = createHash("sha256").update(sessionId).digest("hex").slice(0, 8);
	return join(agentDir, "audit", `${safe}-${suffix}.jsonl`);
}

export interface AuditLogOptions {
	agentDir: string;
	sessionId: string;
	/** Called once when a record cannot be written; the decision is never changed. */
	onFailure?: (message: string) => void;
}

/** One session's audit sink. Construction throws when the file cannot be opened. */
export class AuditLog {
	readonly path: string;
	private fd: number;
	private failureReported = false;
	private readonly onFailure: ((message: string) => void) | undefined;

	constructor(options: AuditLogOptions) {
		this.onFailure = options.onFailure;
		this.path = getAuditLogPath(options.agentDir, options.sessionId);
		mkdirSync(join(options.agentDir, "audit"), { recursive: true, mode: 0o700 });
		// O_APPEND is what makes a complete record from one process land as one append.
		this.fd = openSync(this.path, "a", 0o600);
	}

	/** Record the decision start. Failures are reported and never change the decision. */
	requested(input: AuditRecordInput): void {
		this.write({ ...input, phase: "requested", timestamp: new Date().toISOString() });
	}

	/** Record the final decision. */
	resolved(input: AuditRecordInput, decision: AuditDecision, source: string): void {
		this.write({
			...input,
			phase: "resolved",
			decision,
			source,
			timestamp: new Date().toISOString(),
		});
	}

	private write(entry: ApprovalAuditEntry): void {
		try {
			const data = Buffer.from(`${JSON.stringify(entry)}\n`, "utf8");
			let offset = 0;
			while (offset < data.length) {
				const written = writeSync(this.fd, data, offset);
				if (written <= 0) throw new Error("audit append made no progress");
				offset += written;
			}
		} catch (error) {
			if (this.failureReported) return;
			this.failureReported = true;
			this.onFailure?.(
				`Could not write approval audit record to ${this.path}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	close(): void {
		try {
			closeSync(this.fd);
		} catch {
			// Disposal must succeed even when the descriptor was already closed.
		}
	}
}
