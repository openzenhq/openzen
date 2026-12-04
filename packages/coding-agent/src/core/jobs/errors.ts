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
