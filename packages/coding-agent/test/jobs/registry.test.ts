import { describe, expect, it } from "vitest";
import { JobDisposedError, JobWaitTimeoutError } from "../../src/core/jobs/errors.ts";
import { MAX_JOB_RESULT_BYTES } from "../../src/core/jobs/types.ts";
import { createGate, createJobRegistry, textResult, waitsForAbort } from "./job-test-helpers.ts";

describe("job registry", () => {
	it("starts queued, runs on a microtask, and records the lifecycle", async () => {
		const harness = createJobRegistry();
		const gate = createGate();
		const started = createGate();
		const handle = harness.registry.start({
			kind: "core.test",
			label: "sample",
			run: async () => {
				started.release();
				await gate.promise;
				return { content: [{ type: "text", text: "done" }], details: { ok: true } };
			},
		});

		expect(handle.status()).toBe("queued");
		expect(harness.events).toEqual([]);
		await started.promise;
		expect(handle.status()).toBe("running");
		expect(harness.events.map((event) => event.type)).toEqual(["job_started"]);

		gate.release();
		const outcome = await handle.wait();

		expect(outcome).toMatchObject({
			status: "completed",
			result: { content: [{ type: "text", text: "done" }], details: { ok: true } },
		});
		expect(handle.status()).toBe("completed");
		expect(handle.outcome()).toEqual(outcome);
		expect(harness.events.map((event) => event.type)).toEqual(["job_started", "job_finished"]);
		expect(harness.records.map((record) => record.status)).toEqual(["queued", "completed"]);
		expect(harness.records.at(-1)).toMatchObject({
			id: handle.id,
			kind: "core.test",
			label: "sample",
			status: "completed",
		});
		expect(Object.hasOwn(harness.records.at(-1) ?? {}, "parentToolCallId")).toBe(false);
	});

	it("records the calling tool and session", async () => {
		const harness = createJobRegistry();
		const handle = harness.registry.start({
			kind: "core.test",
			label: "parented",
			parentToolCallId: "call-7",
			run: () => textResult("ok"),
		});
		await handle.wait();

		expect(handle.descriptor).toMatchObject({
			id: handle.id,
			kind: "core.test",
			label: "parented",
			parentToolCallId: "call-7",
			parentSessionId: "session-test",
		});
	});

	it("settles a thrown error as failed with an optional code", async () => {
		const harness = createJobRegistry();
		const handle = harness.registry.start({
			kind: "core.test",
			label: "fails",
			run: () => {
				throw Object.assign(new Error("boom"), { code: "custom_code" });
			},
		});

		const outcome = await handle.wait();

		expect(outcome).toEqual({ status: "failed", error: { message: "boom", code: "custom_code" } });
		expect(handle.status()).toBe("failed");
		expect(harness.events.at(-1)).toMatchObject({ type: "job_finished", status: "failed" });
		expect(harness.records.at(-1)).toMatchObject({ status: "failed" });
	});

	it("fails a result over the size cap", async () => {
		const harness = createJobRegistry();
		const handle = harness.registry.start({
			kind: "core.test",
			label: "large",
			run: () => ({ content: [{ type: "text", text: "x".repeat(MAX_JOB_RESULT_BYTES) }], details: {} }),
		});

		const outcome = await handle.wait();

		expect(outcome).toMatchObject({ status: "failed", error: { code: "job_result_too_large" } });
	});

	it("updates progress, drops oversized details, and truncates the record summary", async () => {
		const harness = createJobRegistry();
		const huge = "x".repeat(9000);
		const handle = harness.registry.start({
			kind: "core.test",
			label: "progress",
			run: (ctx) => {
				ctx.reportProgress({ message: "half", percent: 50, details: { huge } });
				return textResult("y".repeat(5000));
			},
		});
		await handle.wait();

		const progress = harness.events.find((event) => event.type === "job_progress");
		expect(progress).toMatchObject({ type: "job_progress", progress: { message: "half", percent: 50 } });
		if (progress?.type === "job_progress") expect(progress.progress.details).toBeUndefined();
		expect(harness.warnings.some((warning) => warning.includes("progress"))).toBe(true);
		const final = harness.records.at(-1);
		expect(final?.resultSummary?.length).toBeLessThanOrEqual(4096);
	});

	it("lists and filters snapshots and resolves handles by id", async () => {
		const harness = createJobRegistry();
		const gate = createGate();
		const first = harness.registry.start({
			kind: "core.first",
			label: "one",
			run: async () => {
				await gate.promise;
				return textResult("one");
			},
		});
		const second = harness.registry.start({ kind: "core.second", label: "two", run: () => textResult("two") });
		await second.wait();

		expect(harness.registry.get(first.id)).toBe(first);
		expect(harness.registry.get("missing")).toBeUndefined();
		expect(
			harness.registry
				.list()
				.map((snapshot) => snapshot.descriptor.label)
				.sort(),
		).toEqual(["one", "two"]);
		expect(harness.registry.list({ kind: "core.second" }).map((snapshot) => snapshot.descriptor.label)).toEqual([
			"two",
		]);
		expect(harness.registry.list({ status: "completed" }).map((snapshot) => snapshot.descriptor.label)).toEqual([
			"two",
		]);

		gate.release();
		await first.wait();
	});

	it("rejects wait timeout and wait abort but resolves normal failures", async () => {
		const harness = createJobRegistry();
		const handle = harness.registry.start({
			kind: "core.test",
			label: "waits",
			run: (ctx) => waitsForAbort(ctx.signal),
		});
		await expect(handle.wait({ timeoutMs: 5 })).rejects.toBeInstanceOf(JobWaitTimeoutError);

		const controller = new AbortController();
		controller.abort();
		await expect(handle.wait({ signal: controller.signal })).rejects.toBeInstanceOf(Error);

		await handle.cancel();
		await expect(handle.wait()).resolves.toMatchObject({ status: "cancelled" });
	});

	it("refuses to start after dispose", async () => {
		const harness = createJobRegistry();
		harness.registry.dispose();
		expect(() => harness.registry.start({ kind: "core.test", label: "late", run: () => textResult("late") })).toThrow(
			JobDisposedError,
		);
	});
});
