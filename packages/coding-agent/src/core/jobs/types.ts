import type { AgentToolCallOutcome } from "@openzenhq/pi-agent-core";
import type { ImageContent, JsonValue, Model, TextContent } from "@openzenhq/pi-ai";
import type { ExecuteToolOptions, ExtensionSessionContext, ExtensionUIContext } from "../extensions/types.ts";
import type { Settings } from "../settings-manager.ts";

export type JobId = string;
/** Feature-owned, for example `"task.subagent"`. Core kinds use `"core.*"`. */
export type JobKind = string;
export type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "lost";

/** A result larger than this fails the job; the feature must spill the payload itself. */
export const MAX_JOB_RESULT_BYTES = 262_144;
export const MAX_JOB_RESULT_SUMMARY_CHARS = 4_096;
/**
 * Settled job handles kept for `get`/`list`. Older settled handles are evicted first; running and
 * queued jobs are never evicted by this cap.
 */
export const MAX_RETAINED_SETTLED_JOBS = 256;
/** Serialized progress details larger than this are dropped. */
export const MAX_JOB_PROGRESS_DETAILS_BYTES = 8_192;
export const JOB_CANCEL_SETTLE_TIMEOUT_MS = 5_000;
export const JOB_PROGRESS_RECORD_INTERVAL_MS = 1_000;

export interface JobDescriptor {
	readonly id: JobId;
	readonly kind: JobKind;
	readonly label: string;
	readonly parentToolCallId?: string;
	readonly parentSessionId: string;
	readonly createdAt: number;
}

export interface JobProgress {
	readonly message?: string;
	readonly percent?: number;
	/** Bounded, serializable status details for renderers. */
	readonly details?: unknown;
}

export interface JobResult<T = unknown> {
	readonly content: (TextContent | ImageContent)[];
	readonly details?: T;
	readonly structuredContent?: JsonValue;
	readonly isError?: boolean;
}

export interface JobError {
	readonly message: string;
	readonly code?: string;
}

export type JobOutcome<T = unknown> =
	| { status: "completed"; result: JobResult<T> }
	| { status: "failed"; error: JobError }
	| { status: "cancelled"; reason?: string }
	| { status: "lost"; reason: string };

export type JobEvent =
	| { type: "job_started"; job: JobDescriptor; at: number }
	| { type: "job_progress"; jobId: JobId; progress: JobProgress; at: number }
	| {
			type: "job_finished";
			jobId: JobId;
			status: "completed" | "failed" | "cancelled" | "lost";
			result?: JobResult;
			error?: JobError;
			reason?: string;
			at: number;
	  };

export interface JobRunContext {
	readonly jobId: JobId;
	/** Aborted by JobHandle.cancel(), session shutdown, or the job's timeout. */
	readonly signal: AbortSignal;
	readonly cwd: string;
	readonly agentDir: string;
	readonly model: Model<any> | undefined;
	readonly ui: ExtensionUIContext;
	readonly settings: Settings;
	readonly session: ExtensionSessionContext;
	reportProgress(progress: JobProgress): void;
	/** Runs a tool through the same approval/hook pipeline as a model call. */
	executeTool(name: string, args: unknown, options?: ExecuteToolOptions): Promise<AgentToolCallOutcome>;
}

export interface JobSpec<T = unknown> {
	readonly kind: JobKind;
	readonly label: string;
	readonly parentToolCallId?: string;
	/** Abort and fail with code `"job_timeout"` after this long. */
	readonly timeoutMs?: number;
	run(ctx: JobRunContext): Promise<JobResult<T>> | JobResult<T>;
}

export interface JobSnapshot {
	readonly descriptor: JobDescriptor;
	readonly status: JobStatus;
	readonly startedAt?: number;
	readonly endedAt?: number;
	readonly progress?: JobProgress;
	readonly resultSummary?: string;
	readonly error?: JobError;
}

export interface JobLiveness {
	readonly running: number;
	readonly queued: number;
	readonly byKind: Readonly<Record<JobKind, { running: number; queued: number }>>;
}

export interface JobWaitOptions {
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
}

export interface JobHandle<T = unknown> {
	readonly id: JobId;
	readonly descriptor: JobDescriptor;
	status(): JobStatus;
	outcome(): JobOutcome<T> | undefined;
	cancel(reason?: string): Promise<boolean>;
	wait(options?: JobWaitOptions): Promise<JobOutcome<T>>;
	events(): AsyncIterable<JobEvent>;
}

export interface JobRegistry {
	start<T>(spec: JobSpec<T>): JobHandle<T>;
	get(id: JobId): JobHandle | undefined;
	list(filter?: { kind?: JobKind; status?: JobStatus }): readonly JobSnapshot[];
	cancel(id: JobId, reason?: string): Promise<boolean>;
	cancelAll(filter?: { kind?: JobKind }): Promise<void>;
	getLiveness(): JobLiveness;
	subscribe(listener: (event: JobEvent) => void): () => void;
	/** Mark jobs recorded from a previous process as lost and emit `job_finished`/`lost` for each. */
	restore(records: readonly JobRecord[]): void;
	dispose(): void;
}

export interface JobRecord {
	readonly id: JobId;
	readonly kind: JobKind;
	readonly label: string;
	readonly parentToolCallId?: string;
	readonly startedAt: number;
	readonly endedAt?: number;
	readonly status: JobStatus;
	readonly resultSummary?: string;
}
