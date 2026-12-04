import { describe, expect, it } from "vitest";
import { CORE_JOB_ENTRY, readFeatureSessionEntries } from "../../src/core/feature-session-entries.ts";
import type { JobEvent, JobRecord } from "../../src/core/jobs/types.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { createHarness } from "../suite/harness.ts";
import { createJobRegistry, makeRecord, textResult } from "./job-test-helpers.ts";

function latestRecords(manager: SessionManager): Map<string, JobRecord> {
	const latest = new Map<string, JobRecord>();
	for (const entry of readFeatureSessionEntries(manager, CORE_JOB_ENTRY).entries) {
		latest.set(entry.data.id, entry.data);
	}
	return latest;
}

describe("job session restore", () => {
	it("marks recorded queued and running jobs lost and appends the lost record", async () => {
		const sessionManager = SessionManager.inMemory("C:/workspace");
		const running = makeRecord({ id: "job-running", status: "running" });
		const queued = makeRecord({ id: "job-queued", status: "queued" });
		const completed = makeRecord({ id: "job-completed", status: "completed", resultSummary: "done" });
		for (const record of [running, queued, completed]) {
			sessionManager.appendCustomEntry(CORE_JOB_ENTRY.customType, record, {
				schemaVersion: CORE_JOB_ENTRY.version,
			});
		}

		const harness = await createHarness({ sessionManager });
		try {
			expect(harness.session.jobRegistry.get(running.id)?.status()).toBe("lost");
			expect(harness.session.jobRegistry.get(queued.id)?.status()).toBe("lost");
			expect(harness.session.jobRegistry.get(completed.id)).toBeUndefined();

			const latest = latestRecords(sessionManager);
			expect(latest.get(running.id)?.status).toBe("lost");
			expect(latest.get(queued.id)?.status).toBe("lost");
			expect(latest.get(completed.id)?.status).toBe("completed");
			expect(
				readFeatureSessionEntries(sessionManager, CORE_JOB_ENTRY).entries.filter(
					(entry) => entry.data.id === running.id,
				),
			).toHaveLength(2);
		} finally {
			harness.cleanup();
		}
	});

	it("does not restore a job recorded on an abandoned branch", async () => {
		const sessionManager = SessionManager.inMemory("C:/workspace");
		const rootId = sessionManager.appendMessage({ role: "user", content: "root", timestamp: Date.now() });
		const abandoned = makeRecord({ id: "job-abandoned", status: "running" });
		sessionManager.appendCustomEntry(CORE_JOB_ENTRY.customType, abandoned, {
			schemaVersion: CORE_JOB_ENTRY.version,
		});
		sessionManager.branch(rootId);
		const active = makeRecord({ id: "job-active", status: "completed" });
		sessionManager.appendCustomEntry(CORE_JOB_ENTRY.customType, active, {
			schemaVersion: CORE_JOB_ENTRY.version,
		});

		const harness = await createHarness({ sessionManager });
		try {
			expect(harness.session.jobRegistry.get(abandoned.id)).toBeUndefined();
			expect(latestRecords(sessionManager).has(abandoned.id)).toBe(false);
			expect(
				sessionManager
					.getEntries()
					.filter((entry) => entry.type === "custom" && entry.customType === CORE_JOB_ENTRY.customType),
			).toHaveLength(2);
		} finally {
			harness.cleanup();
		}
	});

	it("skips a malformed job record with a warning", async () => {
		const sessionManager = SessionManager.inMemory("C:/workspace");
		sessionManager.appendCustomEntry(
			CORE_JOB_ENTRY.customType,
			{ id: "bad", kind: "core.test", label: "bad", startedAt: 1, status: "bogus" },
			{ schemaVersion: CORE_JOB_ENTRY.version },
		);
		const warnings: string[] = [];
		const harness = await createHarness({ sessionManager, onWarning: (message) => warnings.push(message) });
		try {
			expect(harness.session.jobRegistry.list()).toEqual([]);
			expect(warnings.some((warning) => warning.includes("core.job"))).toBe(true);
		} finally {
			harness.cleanup();
		}
	});

	it("dispose cancels running jobs", async () => {
		const harness = await createHarness();
		const handle = harness.session.jobRegistry.start({
			kind: "core.test",
			label: "long",
			run: () => new Promise<never>(() => {}),
		});
		await Promise.resolve();
		expect(handle.status()).toBe("running");

		harness.cleanup();

		expect(handle.status()).toBe("cancelled");
	});

	it("restore emits one lost finish event and record per restored job", () => {
		const harness = createJobRegistry();
		const events: JobEvent[] = [];
		harness.registry.subscribe((event) => events.push(event));
		const restorable = [
			makeRecord({ id: "running", status: "running" }),
			makeRecord({ id: "queued", status: "queued" }),
			makeRecord({ id: "completed", status: "completed" }),
		];

		harness.registry.restore(restorable);

		const finished = events.filter((event) => event.type === "job_finished");
		expect(finished).toHaveLength(2);
		expect(finished.every((event) => event.type === "job_finished" && event.status === "lost")).toBe(true);
		expect(harness.records.map((record) => record.status)).toEqual(["lost", "lost"]);
		expect(harness.registry.get("completed")).toBeUndefined();
	});

	it("restore skips a malformed record with a warning", () => {
		const harness = createJobRegistry();
		harness.registry.restore([{ id: 42 } as unknown as JobRecord]);
		expect(harness.records).toEqual([]);
		expect(harness.warnings.some((warning) => warning.includes("job record"))).toBe(true);
	});

	it("waits for a normal job result after restore", async () => {
		const harness = createJobRegistry();
		const handle = harness.registry.start({ kind: "core.test", label: "normal", run: () => textResult("ok") });
		harness.registry.restore([]);
		await expect(handle.wait()).resolves.toMatchObject({ status: "completed" });
	});
});
