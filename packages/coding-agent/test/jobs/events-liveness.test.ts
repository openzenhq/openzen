import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobEvent } from "../../src/core/jobs/types.ts";
import { createGate, createJobRegistry, textResult } from "./job-test-helpers.ts";

afterEach(() => {
	vi.useRealTimers();
});

describe("job events and liveness", () => {
	it("subscribes and unsubscribes listeners", async () => {
		const harness = createJobRegistry();
		const seen: JobEvent[] = [];
		const unsubscribe = harness.registry.subscribe((event) => seen.push(event));
		const handle = harness.registry.start({ kind: "core.test", label: "events", run: () => textResult("ok") });
		await handle.wait();
		expect(seen.map((event) => event.type)).toEqual(["job_started", "job_finished"]);

		unsubscribe();
		const second = harness.registry.start({ kind: "core.test", label: "ignored", run: () => textResult("ok") });
		await second.wait();
		expect(seen.map((event) => event.type)).toEqual(["job_started", "job_finished"]);
	});

	it("contains a throwing listener and reports it", async () => {
		const harness = createJobRegistry();
		harness.registry.subscribe(() => {
			throw new Error("listener boom");
		});
		const handle = harness.registry.start({ kind: "core.test", label: "bad listener", run: () => textResult("ok") });

		await expect(handle.wait()).resolves.toMatchObject({ status: "completed" });
		// The listener sees job_started and job_finished; each throw is reported and contained.
		expect(harness.errors.map((error) => error.message)).toEqual(["listener boom", "listener boom"]);
	});

	it("yields live events from a handle", async () => {
		const harness = createJobRegistry();
		const gate = createGate();
		const handle = harness.registry.start({
			kind: "core.test",
			label: "live",
			run: async () => {
				await gate.promise;
				return textResult("done");
			},
		});
		const iterator = handle.events()[Symbol.asyncIterator]();
		const first = await iterator.next();
		expect(first.value?.type).toBe("job_started");

		gate.release();
		const second = await iterator.next();
		expect(second.value?.type).toBe("job_finished");
	});

	it("yields the single final event for an already settled job", async () => {
		const harness = createJobRegistry();
		const handle = harness.registry.start({ kind: "core.test", label: "settled", run: () => textResult("done") });
		await handle.wait();

		const events: JobEvent[] = [];
		for await (const event of handle.events()) events.push(event);

		expect(events.map((event) => event.type)).toEqual(["job_finished"]);
	});

	it("counts queued and running jobs by kind", async () => {
		const harness = createJobRegistry();
		const gate = createGate();
		const started = createGate();
		const first = harness.registry.start({
			kind: "core.first",
			label: "first",
			run: async () => {
				started.release();
				await gate.promise;
				return textResult("first");
			},
		});
		expect(harness.registry.getLiveness()).toEqual({
			running: 0,
			queued: 1,
			byKind: { "core.first": { running: 0, queued: 1 } },
		});
		await started.promise;

		const second = harness.registry.start({
			kind: "core.second",
			label: "second",
			run: () => new Promise<never>(() => {}),
		});
		expect(harness.registry.getLiveness()).toEqual({
			running: 1,
			queued: 1,
			byKind: {
				"core.first": { running: 1, queued: 0 },
				"core.second": { running: 0, queued: 1 },
			},
		});

		await second.cancel();
		gate.release();
		await first.wait();
		expect(harness.registry.getLiveness()).toEqual({ running: 0, queued: 0, byKind: {} });
	});

	it("coalesces running records to at most one per second", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
		const harness = createJobRegistry();
		const gate = createGate();
		const started = createGate();
		const handle = harness.registry.start({
			kind: "core.test",
			label: "coalesce",
			run: async (ctx) => {
				started.release();
				await gate.promise;
				ctx.reportProgress({ message: "late" });
				return textResult("done");
			},
		});
		await started.promise;
		expect(harness.records.map((record) => record.status)).toEqual(["queued"]);

		vi.setSystemTime(new Date("2026-01-01T00:00:01.500Z"));
		const registryRecordCount = harness.records.length;
		gate.release();
		await handle.wait();

		const runningRecords = harness.records.filter((record) => record.status === "running");
		expect(runningRecords).toHaveLength(1);
		expect(harness.records.length).toBe(registryRecordCount + 2);
		expect(harness.records.map((record) => record.status)).toEqual(["queued", "running", "completed"]);
	});
});
