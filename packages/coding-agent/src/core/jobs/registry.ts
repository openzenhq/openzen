import { randomUUID } from "node:crypto";
import {
	JobDisposedError,
	JobResultNotSerializableError,
	JobResultTooLargeError,
	JobWaitAbortedError,
	JobWaitTimeoutError,
} from "./errors.ts";
import {
	JOB_CANCEL_SETTLE_TIMEOUT_MS,
	JOB_PROGRESS_RECORD_INTERVAL_MS,
	type JobDescriptor,
	type JobError,
	type JobEvent,
	type JobHandle,
	type JobId,
	type JobKind,
	type JobLiveness,
	type JobOutcome,
	type JobProgress,
	type JobRecord,
	type JobRegistry,
	type JobResult,
	type JobRunContext,
	type JobSnapshot,
	type JobSpec,
	type JobStatus,
	type JobWaitOptions,
	MAX_JOB_PROGRESS_DETAILS_BYTES,
	MAX_JOB_RESULT_BYTES,
	MAX_JOB_RESULT_SUMMARY_CHARS,
	MAX_RETAINED_SETTLED_JOBS,
} from "./types.ts";

export interface JobRegistryOptions {
	/** Bind UI, settings, session facade, model, and nested tool execution to one job. */
	createContext(jobId: JobId, signal: AbortSignal, reportProgress: (progress: JobProgress) => void): JobRunContext;
	getSessionId(): string;
	/** Append a `core.job` record. A failed append warns and does not fail the job. */
	appendRecord(record: JobRecord): void;
	onWarning?(message: string): void;
	/** A subscriber throwing does not stop other subscribers. */
	onListenerError?(error: Error): void;
	/** Internal: forwards job events to registry subscribers. */
	onJobEvent?(event: JobEvent): void;
}

interface Waiter<T> {
	resolve(outcome: JobOutcome<T>): void;
	reject(error: Error): void;
	timer?: ReturnType<typeof setTimeout>;
	signal?: AbortSignal;
	abortHandler?: () => void;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isJobResult(value: unknown): value is JobResult {
	return isPlainObject(value) && Array.isArray(value.content);
}

function resultBytes(result: JobResult): number {
	let serialized: string;
	try {
		serialized = JSON.stringify({
			content: result.content,
			details: result.details,
			structuredContent: result.structuredContent,
		});
	} catch {
		throw new JobResultNotSerializableError();
	}
	return Buffer.byteLength(serialized, "utf8");
}

function summarize(result: JobResult): string | undefined {
	const text = result.content
		.filter((block): block is { type: "text"; text: string } => block.type === "text")
		.map((block) => block.text)
		.join("\n");
	if (text.length === 0) return undefined;
	return text.length > MAX_JOB_RESULT_SUMMARY_CHARS ? text.slice(0, MAX_JOB_RESULT_SUMMARY_CHARS) : text;
}

function errorCode(error: unknown): string | undefined {
	if (!isPlainObject(error)) return undefined;
	return typeof error.code === "string" ? error.code : undefined;
}

function recordStart(descriptor: JobDescriptor): number {
	return descriptor.createdAt;
}

class Job<T> {
	readonly descriptor: JobDescriptor;
	private readonly options: JobRegistryOptions;
	private readonly spec: JobSpec<T>;
	private readonly abortController = new AbortController();
	private statusValue: JobStatus = "queued";
	private outcomeValue: JobOutcome<T> | undefined;
	private startedAt: number | undefined;
	private endedAt: number | undefined;
	private progress: JobProgress | undefined;
	private resultSummary: string | undefined;
	private error: JobError | undefined;
	private finalEvent: JobEvent | undefined;
	private timeoutTimer: ReturnType<typeof setTimeout> | undefined;
	private lastRecordAt = 0;
	private cancelRequested = false;
	private cancelReason: string | undefined;
	private settledPromise: Promise<void>;
	private resolveSettled!: () => void;
	private readonly waiters = new Set<Waiter<T>>();
	private readonly eventListeners = new Set<(event: JobEvent) => void>();
	private disposed = false;

	constructor(descriptor: JobDescriptor, spec: JobSpec<T>, options: JobRegistryOptions) {
		this.descriptor = descriptor;
		this.spec = spec;
		this.options = options;
		this.settledPromise = new Promise<void>((resolve) => {
			this.resolveSettled = resolve;
		});
	}

	get id(): JobId {
		return this.descriptor.id;
	}

	start(): void {
		this.appendRecord("queued");
		this.lastRecordAt = Date.now();
		queueMicrotask(() => {
			void this.run();
		});
	}

	private async run(): Promise<void> {
		if (this.outcomeValue || this.disposed) return;
		this.statusValue = "running";
		this.startedAt = Date.now();
		this.emitEvent({ type: "job_started", job: this.descriptor, at: this.startedAt });

		if (this.spec.timeoutMs !== undefined) {
			this.timeoutTimer = setTimeout(
				() => {
					if (this.outcomeValue) return;
					this.abortController.abort();
					this.fail({ message: `Job timed out after ${this.spec.timeoutMs}ms`, code: "job_timeout" });
				},
				Math.max(0, this.spec.timeoutMs),
			);
		}

		try {
			const context = this.options.createContext(this.id, this.abortController.signal, (progress) =>
				this.reportProgress(progress),
			);
			const result = await this.spec.run(context);
			if (this.outcomeValue) return;
			if (this.cancelRequested) {
				this.settleCancelled();
				return;
			}
			if (!isJobResult(result)) {
				this.fail({ message: "Job returned an invalid result" });
				return;
			}
			if (resultBytes(result) > MAX_JOB_RESULT_BYTES) {
				throw new JobResultTooLargeError(`Job result exceeds ${MAX_JOB_RESULT_BYTES} bytes`);
			}
			this.settleCompleted(result);
		} catch (error) {
			if (this.outcomeValue) return;
			if (this.cancelRequested) {
				this.settleCancelled();
				return;
			}
			if (error instanceof JobResultNotSerializableError) {
				this.fail({ message: error.message, code: "job_result_not_serializable" });
				return;
			}
			if (error instanceof JobResultTooLargeError) {
				this.fail({ message: error.message, code: "job_result_too_large" });
				return;
			}
			const code = errorCode(error);
			this.fail({
				message: error instanceof Error ? error.message : String(error),
				...(code === undefined ? {} : { code }),
			});
		}
	}

	private reportProgress(progress: JobProgress): void {
		if (this.outcomeValue) return;
		let details = progress.details;
		if (details !== undefined) {
			try {
				const serialized = JSON.stringify(details);
				if (Buffer.byteLength(serialized, "utf8") > MAX_JOB_PROGRESS_DETAILS_BYTES) {
					details = undefined;
					this.warn(
						`Job ${this.id} progress details exceed ${MAX_JOB_PROGRESS_DETAILS_BYTES} bytes; dropping details`,
					);
				}
			} catch {
				details = undefined;
				this.warn(`Job ${this.id} progress details are not serializable; dropping details`);
			}
		}
		const next: JobProgress = {
			...(progress.message === undefined ? {} : { message: progress.message }),
			...(progress.percent === undefined ? {} : { percent: progress.percent }),
			...(details === undefined ? {} : { details }),
		};
		this.progress = next;
		this.emitEvent({ type: "job_progress", jobId: this.id, progress: next, at: Date.now() });

		const now = Date.now();
		if (now - this.lastRecordAt >= JOB_PROGRESS_RECORD_INTERVAL_MS) {
			this.appendRecord("running");
			this.lastRecordAt = now;
		}
	}

	private settleCompleted(result: JobResult<T>): void {
		if (this.outcomeValue) return;
		this.resultSummary = summarize(result);
		this.settle(
			{ status: "completed", result },
			{
				type: "job_finished",
				jobId: this.id,
				status: "completed",
				result,
				at: Date.now(),
			},
		);
	}

	private fail(error: JobError): void {
		if (this.outcomeValue) return;
		this.error = error;
		this.settle(
			{ status: "failed", error },
			{
				type: "job_finished",
				jobId: this.id,
				status: "failed",
				error,
				at: Date.now(),
			},
		);
	}

	private settleCancelled(): void {
		if (this.outcomeValue) return;
		const reason = this.cancelReason;
		this.settle(
			{ status: "cancelled", ...(reason === undefined ? {} : { reason }) },
			{
				type: "job_finished",
				jobId: this.id,
				status: "cancelled",
				...(reason === undefined ? {} : { reason }),
				at: Date.now(),
			},
		);
	}

	settleLost(reason: string): void {
		if (this.outcomeValue) return;
		this.settle(
			{ status: "lost", reason },
			{
				type: "job_finished",
				jobId: this.id,
				status: "lost",
				reason,
				at: Date.now(),
			},
		);
	}

	private settle(outcome: JobOutcome<T>, event: JobEvent): void {
		if (this.outcomeValue) return;
		this.outcomeValue = outcome;
		this.statusValue = outcome.status;
		this.endedAt = Date.now();
		this.finalEvent = event;
		this.appendRecord(outcome.status, this.endedAt);
		this.emitEvent(event);
		if (this.timeoutTimer !== undefined) {
			clearTimeout(this.timeoutTimer);
			this.timeoutTimer = undefined;
		}
		for (const waiter of this.waiters) {
			this.cleanupWaiter(waiter);
			waiter.resolve(outcome);
		}
		this.waiters.clear();
		this.resolveSettled();
	}

	private appendRecord(status: JobStatus, endedAt?: number): void {
		const record: JobRecord = {
			id: this.id,
			kind: this.descriptor.kind,
			label: this.descriptor.label,
			...(this.descriptor.parentToolCallId === undefined
				? {}
				: { parentToolCallId: this.descriptor.parentToolCallId }),
			startedAt: this.startedAt ?? recordStart(this.descriptor),
			...(endedAt === undefined ? {} : { endedAt }),
			status,
			...(status === "completed" && this.resultSummary !== undefined ? { resultSummary: this.resultSummary } : {}),
		};
		try {
			this.options.appendRecord(record);
		} catch (error) {
			this.warn(`Failed to append core.job record: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	private emitEvent(event: JobEvent): void {
		for (const listener of this.eventListeners) {
			try {
				listener(event);
			} catch (error) {
				this.options.onListenerError?.(error instanceof Error ? error : new Error(String(error)));
			}
		}
		this.options.onJobEvent?.(event);
	}

	private warn(message: string): void {
		this.options.onWarning?.(message);
	}

	private cleanupWaiter(waiter: Waiter<T>): void {
		if (waiter.timer !== undefined) {
			clearTimeout(waiter.timer);
			waiter.timer = undefined;
		}
		if (waiter.signal !== undefined && waiter.abortHandler !== undefined) {
			waiter.signal.removeEventListener("abort", waiter.abortHandler);
			waiter.signal = undefined;
			waiter.abortHandler = undefined;
		}
	}

	private removeWaiter(waiter: Waiter<T>): void {
		this.cleanupWaiter(waiter);
		this.waiters.delete(waiter);
	}

	status(): JobStatus {
		return this.statusValue;
	}

	outcome(): JobOutcome<T> | undefined {
		return this.outcomeValue;
	}

	async cancel(reason?: string): Promise<boolean> {
		if (this.outcomeValue) return false;
		this.cancelRequested = true;
		this.cancelReason = reason;
		if (this.statusValue === "queued") {
			this.settleCancelled();
			return true;
		}
		this.abortController.abort();
		await this.waitForSettlement();
		if (!this.outcomeValue) this.settleCancelled();
		return true;
	}

	private async waitForSettlement(): Promise<void> {
		if (this.outcomeValue) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<void>((resolve) => {
			timer = setTimeout(resolve, JOB_CANCEL_SETTLE_TIMEOUT_MS);
		});
		try {
			await Promise.race([this.settledPromise, timeout]);
		} finally {
			if (timer !== undefined) clearTimeout(timer);
		}
	}

	wait(options: JobWaitOptions = {}): Promise<JobOutcome<T>> {
		if (this.outcomeValue) return Promise.resolve(this.outcomeValue);
		const signal = options.signal;
		if (signal?.aborted) return Promise.reject(new JobWaitAbortedError());
		return new Promise<JobOutcome<T>>((resolve, reject) => {
			const waiter: Waiter<T> = { resolve, reject };
			if (options.timeoutMs !== undefined) {
				waiter.timer = setTimeout(
					() => {
						this.removeWaiter(waiter);
						reject(new JobWaitTimeoutError(`Job wait timed out after ${options.timeoutMs}ms`));
					},
					Math.max(0, options.timeoutMs),
				);
			}
			if (signal !== undefined) {
				waiter.signal = signal;
				waiter.abortHandler = () => {
					this.removeWaiter(waiter);
					reject(new JobWaitAbortedError());
				};
				signal.addEventListener("abort", waiter.abortHandler, { once: true });
			}
			this.waiters.add(waiter);
		});
	}

	async *events(): AsyncIterable<JobEvent> {
		if (this.outcomeValue) {
			if (this.finalEvent !== undefined) yield this.finalEvent;
			return;
		}
		const queue: JobEvent[] = [];
		let notify: (() => void) | undefined;
		const listener = (event: JobEvent) => {
			queue.push(event);
			notify?.();
			notify = undefined;
		};
		this.eventListeners.add(listener);
		try {
			while (true) {
				const next = queue.shift();
				if (next !== undefined) {
					yield next;
					continue;
				}
				if (this.outcomeValue) return;
				await new Promise<void>((resolve) => {
					notify = resolve;
				});
			}
		} finally {
			this.eventListeners.delete(listener);
		}
	}

	snapshot(): JobSnapshot {
		return {
			descriptor: this.descriptor,
			status: this.statusValue,
			...(this.startedAt === undefined ? {} : { startedAt: this.startedAt }),
			...(this.endedAt === undefined ? {} : { endedAt: this.endedAt }),
			...(this.progress === undefined ? {} : { progress: this.progress }),
			...(this.resultSummary === undefined ? {} : { resultSummary: this.resultSummary }),
			...(this.error === undefined ? {} : { error: this.error }),
		};
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.cancelRequested = true;
		this.cancelReason = "job registry disposed";
		if (!this.outcomeValue) this.settleCancelled();
		this.abortController.abort();
		if (this.timeoutTimer !== undefined) {
			clearTimeout(this.timeoutTimer);
			this.timeoutTimer = undefined;
		}
		for (const waiter of this.waiters) this.cleanupWaiter(waiter);
		this.waiters.clear();
		this.eventListeners.clear();
	}

	static restore(record: JobRecord, options: JobRegistryOptions): Job<unknown> {
		const descriptor: JobDescriptor = {
			id: record.id,
			kind: record.kind,
			label: record.label,
			...(record.parentToolCallId === undefined ? {} : { parentToolCallId: record.parentToolCallId }),
			parentSessionId: options.getSessionId(),
			createdAt: record.startedAt,
		};
		const job = new Job<unknown>(
			descriptor,
			{ kind: record.kind, label: record.label, run: () => ({ content: [] }) },
			options,
		);
		job.startedAt = record.startedAt;
		return job;
	}
}

function isJobRecord(value: unknown): value is JobRecord {
	if (!isPlainObject(value)) return false;
	if (typeof value.id !== "string" || value.id.length === 0) return false;
	if (typeof value.kind !== "string" || value.kind.length === 0) return false;
	if (typeof value.label !== "string" || value.label.length === 0) return false;
	if (typeof value.startedAt !== "number" || !Number.isFinite(value.startedAt)) return false;
	if (
		value.status !== "queued" &&
		value.status !== "running" &&
		value.status !== "completed" &&
		value.status !== "failed" &&
		value.status !== "cancelled" &&
		value.status !== "lost"
	) {
		return false;
	}
	if (value.parentToolCallId !== undefined && typeof value.parentToolCallId !== "string") return false;
	if (value.endedAt !== undefined && typeof value.endedAt !== "number") return false;
	if (value.resultSummary !== undefined && typeof value.resultSummary !== "string") return false;
	return true;
}

/**
 * A session-scoped registry. Jobs are process-local; restore only marks records lost.
 *
 * The registry retains at most `MAX_RETAINED_SETTLED_JOBS` settled handles. On overflow the
 * oldest settled handle is evicted; a restored lost job counts as settled. Evicted ids disappear
 * from both `get` and `list`. Running and queued jobs are never counted or evicted.
 */
export class SessionJobRegistry implements JobRegistry {
	private readonly options: JobRegistryOptions;
	private readonly jobs = new Map<JobId, Job<unknown>>();
	private readonly subscribers = new Set<(event: JobEvent) => void>();
	/** Settled job ids in finish order; the front is the oldest eviction candidate. */
	private readonly settled: JobId[] = [];
	private disposed = false;

	constructor(options: JobRegistryOptions) {
		this.options = {
			...options,
			onJobEvent: (event) => {
				this.emit(event);
				if (event.type === "job_finished") this.noteSettled(event.jobId);
			},
		};
	}

	private noteSettled(id: JobId): void {
		if (this.settled.includes(id)) return;
		this.settled.push(id);
		this.evictSettled();
	}

	private evictSettled(): void {
		while (this.settled.length > MAX_RETAINED_SETTLED_JOBS) {
			const id = this.settled.shift();
			if (id === undefined) return;
			this.jobs.delete(id);
		}
	}

	start<T>(spec: JobSpec<T>): JobHandle<T> {
		if (this.disposed) throw new JobDisposedError();
		if (typeof spec.kind !== "string" || spec.kind.length === 0) {
			throw new Error("Job kind must be a non-empty string");
		}
		if (typeof spec.label !== "string" || spec.label.length === 0) {
			throw new Error("Job label must be a non-empty string");
		}
		if (typeof spec.run !== "function") {
			throw new Error("Job spec must define run()");
		}
		if (
			spec.timeoutMs !== undefined &&
			(typeof spec.timeoutMs !== "number" || !Number.isFinite(spec.timeoutMs) || spec.timeoutMs < 0)
		) {
			throw new Error("Job timeoutMs must be a non-negative finite number");
		}

		const descriptor: JobDescriptor = {
			id: randomUUID(),
			kind: spec.kind,
			label: spec.label,
			...(spec.parentToolCallId === undefined ? {} : { parentToolCallId: spec.parentToolCallId }),
			parentSessionId: this.options.getSessionId(),
			createdAt: Date.now(),
		};
		const job = new Job<T>(descriptor, spec, this.options);
		this.jobs.set(job.id, job);
		job.start();
		return job;
	}

	get(id: JobId): JobHandle | undefined {
		return this.jobs.get(id);
	}

	/** Snapshots of retained jobs only; an evicted settled handle is no longer listed. */
	list(filter: { kind?: JobKind; status?: JobStatus } = {}): readonly JobSnapshot[] {
		const snapshots: JobSnapshot[] = [];
		for (const job of this.jobs.values()) {
			if (filter.kind !== undefined && job.descriptor.kind !== filter.kind) continue;
			if (filter.status !== undefined && job.status() !== filter.status) continue;
			snapshots.push(job.snapshot());
		}
		return snapshots;
	}

	async cancel(id: JobId, reason?: string): Promise<boolean> {
		return (await this.jobs.get(id)?.cancel(reason)) ?? false;
	}

	async cancelAll(filter: { kind?: JobKind } = {}): Promise<void> {
		const jobs = [...this.jobs.values()].filter(
			(job) => filter.kind === undefined || job.descriptor.kind === filter.kind,
		);
		for (const job of jobs) {
			try {
				await job.cancel();
			} catch (error) {
				this.options.onWarning?.(
					`Failed to cancel job ${job.id}: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
	}

	getLiveness(): JobLiveness {
		const byKind: Record<JobKind, { running: number; queued: number }> = {};
		let running = 0;
		let queued = 0;
		for (const job of this.jobs.values()) {
			const status = job.status();
			if (status !== "running" && status !== "queued") continue;
			let counts = byKind[job.descriptor.kind];
			if (counts === undefined) {
				counts = { running: 0, queued: 0 };
				byKind[job.descriptor.kind] = counts;
			}
			counts[status]++;
			if (status === "running") running++;
			else queued++;
		}
		return { running, queued, byKind };
	}

	subscribe(listener: (event: JobEvent) => void): () => void {
		if (this.disposed) return () => {};
		this.subscribers.add(listener);
		return () => {
			this.subscribers.delete(listener);
		};
	}

	restore(records: readonly JobRecord[]): void {
		if (this.disposed) return;
		for (const record of records) {
			if (!isJobRecord(record)) {
				this.options.onWarning?.("Skipping malformed job record");
				continue;
			}
			if (record.status !== "queued" && record.status !== "running") continue;
			if (this.jobs.has(record.id)) continue;
			const job = Job.restore(record, this.options);
			this.jobs.set(record.id, job);
			job.settleLost("Session restarted before the job finished");
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		for (const job of this.jobs.values()) job.dispose();
		this.jobs.clear();
		this.settled.length = 0;
		this.subscribers.clear();
	}

	private emit(event: JobEvent): void {
		for (const listener of this.subscribers) {
			try {
				listener(event);
			} catch (error) {
				this.options.onListenerError?.(error instanceof Error ? error : new Error(String(error)));
			}
		}
	}
}

/** A settled handle for a hand-built runner with no bound session registry. */
function unboundJobHandle<T>(spec: JobSpec<T>): JobHandle<T> {
	const reason = "No job registry is bound to this extension context";
	const descriptor: JobDescriptor = {
		id: randomUUID(),
		kind: spec.kind,
		label: spec.label,
		...(spec.parentToolCallId === undefined ? {} : { parentToolCallId: spec.parentToolCallId }),
		parentSessionId: "",
		createdAt: Date.now(),
	};
	const outcome: JobOutcome<unknown> = { status: "cancelled", reason };
	const event: JobEvent = {
		type: "job_finished",
		jobId: descriptor.id,
		status: "cancelled",
		reason,
		at: Date.now(),
	};
	return {
		id: descriptor.id,
		descriptor,
		status: () => "cancelled",
		outcome: () => outcome as JobOutcome<T>,
		cancel: async () => false,
		wait: async () => outcome as JobOutcome<T>,
		async *events(): AsyncIterable<JobEvent> {
			yield event;
		},
	};
}

/**
 * Default for hand-built runners: no session is bound, so a started job settles as cancelled
 * instead of running. The real session registry rejects starts after dispose with
 * `JobDisposedError`; this default is a disposed/no-op handle, not a silently running job.
 */
export const noOpJobRegistry: JobRegistry = {
	start<T>(spec: JobSpec<T>): JobHandle<T> {
		return unboundJobHandle(spec);
	},
	get: () => undefined,
	list: () => [],
	cancel: async () => false,
	cancelAll: async () => {},
	getLiveness: () => ({ running: 0, queued: 0, byKind: {} }),
	subscribe: () => () => {},
	restore: () => {},
	dispose: () => {},
};
