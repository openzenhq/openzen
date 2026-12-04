import { describe, expect, it } from "vitest";
import type { JobRunContext } from "../../src/core/jobs/types.ts";
import { createGate, createJobRegistry, textResult, waitsForAbort } from "./job-test-helpers.ts";

describe("job cancellation", () => {
	it("cancels a queued job before its run starts", async () => {
		const harness = createJobRegistry();
		let ran = false;
		const handle = harness.registry.start({
			kind: "core.test",
			label: "queued",
			run: () => {
				ran = true;
				return textResult("ran");
			},
		});

		await expect(handle.cancel("stop")).resolves.toBe(true);
		expect(handle.status()).toBe("cancelled");
		await Promise.resolve();
		expect(ran).toBe(false);
		await expect(handle.wait()).resolves.toEqual({ status: "cancelled", reason: "stop" });
	});

	it("aborts a running job and settles it as cancelled", async () => {
		const harness = createJobRegistry();
		const started = createGate();
		const handle = harness.registry.start({
			kind: "core.test",
			label: "running",
			run: (ctx) => {
				started.release();
				return waitsForAbort(ctx.signal);
			},
		});
		await started.promise;
		expect(handle.status()).toBe("running");

		await expect(handle.cancel("user stop")).resolves.toBe(true);
		expect(handle.status()).toBe("cancelled");
		await expect(handle.wait()).resolves.toEqual({ status: "cancelled", reason: "user stop" });
	});

	it("does not cancel a settled job", async () => {
		const harness = createJobRegistry();
		const handle = harness.registry.start({ kind: "core.test", label: "done", run: () => textResult("ok") });
		await handle.wait();

		await expect(handle.cancel()).resolves.toBe(false);
		expect(handle.status()).toBe("completed");
	});

	it("fails a job after its timeout", async () => {
		const harness = createJobRegistry();
		const handle = harness.registry.start({
			kind: "core.test",
			label: "timeout",
			timeoutMs: 10,
			run: () => new Promise<never>(() => {}),
		});

		const outcome = await handle.wait({ timeoutMs: 1000 });

		expect(outcome).toMatchObject({ status: "failed", error: { code: "job_timeout" } });
		expect(handle.status()).toBe("failed");
	});

	it("cancelAll cancels in start order and never rejects", async () => {
		const harness = createJobRegistry();
		const order: string[] = [];
		const started = createGate();
		let startedCount = 0;
		const makeRun = (id: string) => (ctx: JobRunContext) => {
			startedCount++;
			if (startedCount === 2) started.release();
			return waitsForAbort(ctx.signal, () => order.push(id));
		};
		const first = harness.registry.start({ kind: "core.test", label: "first", run: makeRun("first") });
		const second = harness.registry.start({ kind: "core.test", label: "second", run: makeRun("second") });
		await started.promise;

		await harness.registry.cancelAll();

		expect(order).toEqual(["first", "second"]);
		expect(first.status()).toBe("cancelled");
		expect(second.status()).toBe("cancelled");
	});

	it("continues cancelAll after a run throws on abort", async () => {
		const harness = createJobRegistry();
		const started = createGate();
		const handle = harness.registry.start({
			kind: "core.test",
			label: "throws",
			run: (ctx) => {
				started.release();
				return new Promise<never>((_resolve, reject) => {
					ctx.signal.addEventListener("abort", () => reject(new Error("abort failed")), { once: true });
				});
			},
		});
		await started.promise;

		await expect(harness.registry.cancelAll()).resolves.toBeUndefined();
		expect(handle.status()).toBe("cancelled");
	});
});
