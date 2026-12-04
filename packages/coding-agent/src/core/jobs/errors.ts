/** `ctx.executeTool()` needs a turn; commands and session_start handlers run before one exists. */
export class NoActiveTurnError extends Error {
	readonly code = "no_active_turn";

	constructor(message = "executeTool requires an active turn; this context has none") {
		super(message);
		this.name = "NoActiveTurnError";
	}
}

export class JobWaitTimeoutError extends Error {
	constructor(message = "Job wait timed out") {
		super(message);
		this.name = "JobWaitTimeoutError";
	}
}

export class JobWaitAbortedError extends Error {
	constructor(message = "Job wait aborted") {
		super(message);
		this.name = "JobWaitAbortedError";
	}
}

export class JobDisposedError extends Error {
	constructor(message = "Job registry is disposed") {
		super(message);
		this.name = "JobDisposedError";
	}
}

export class JobResultTooLargeError extends Error {
	constructor(message = "Job result is too large") {
		super(message);
		this.name = "JobResultTooLargeError";
	}
}

/** The result's details/structured content cannot be serialized, so its size cannot be checked. */
export class JobResultNotSerializableError extends Error {
	readonly code = "job_result_not_serializable";

	constructor(message = "Job result is not serializable") {
		super(message);
		this.name = "JobResultNotSerializableError";
	}
}
