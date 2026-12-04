import type { ExtensionSessionContext, ExtensionUIContext } from "../../src/core/extensions/types.ts";
import { SessionJobRegistry } from "../../src/core/jobs/registry.ts";
import type { JobEvent, JobRecord, JobRunContext } from "../../src/core/jobs/types.ts";

export interface JobTestHarness {
	registry: SessionJobRegistry;
	events: JobEvent[];
	records: JobRecord[];
	warnings: string[];
	errors: Error[];
}

export function createJobRegistry(overrides: Partial<ConstructorParameters<typeof SessionJobRegistry>[0]> = {}) {
	const events: JobEvent[] = [];
	const records: JobRecord[] = [];
	const warnings: string[] = [];
	const errors: Error[] = [];
	const registry = new SessionJobRegistry({
		getSessionId: () => "session-test",
		createContext: (jobId, signal, reportProgress): JobRunContext => ({
			jobId,
			signal,
			cwd: "C:/workspace",
			agentDir: "C:/agent",
			model: undefined,
			ui: {} as ExtensionUIContext,
			settings: {},
			session: {} as ExtensionSessionContext,
			reportProgress,
			executeTool: async (name) => ({
				toolCall: { type: "toolCall", id: "nested-1", name, arguments: {} },
				result: { content: [], details: {} },
				isError: false,
			}),
		}),
		appendRecord: (record) => {
			records.push(record);
		},
		onWarning: (message) => {
			warnings.push(message);
		},
		onListenerError: (error) => {
			errors.push(error);
		},
		...overrides,
	});
	registry.subscribe((event) => {
		events.push(event);
	});
	return { registry, events, records, warnings, errors };
}

export function createGate(): { promise: Promise<void>; release: () => void } {
	let release!: () => void;
	const promise = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { promise, release };
}

export function waitsForAbort(signal: AbortSignal, onAbort?: () => void): Promise<never> {
	return new Promise<never>((_resolve, reject) => {
		signal.addEventListener(
			"abort",
			() => {
				onAbort?.();
				reject(new Error("aborted"));
			},
			{ once: true },
		);
	});
}

export function textResult(text: string) {
	return { content: [{ type: "text" as const, text }], details: {} };
}

export function makeRecord(overrides: Partial<JobRecord> & Pick<JobRecord, "id" | "status">): JobRecord {
	return {
		kind: "core.test",
		label: overrides.id,
		startedAt: Date.now(),
		...overrides,
	};
}
