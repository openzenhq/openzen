import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@openzenhq/pi-agent-core";
import { createAssistantMessageEventStream, getModel } from "@openzenhq/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentSession } from "../src/core/agent-session.ts";
import type { AgentSessionRuntime } from "../src/core/agent-session-runtime.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ExtensionFormRequest, ExtensionFormResult } from "../src/core/extensions/types.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { runRpcMode } from "../src/modes/rpc/rpc-mode.ts";
import type * as Shell from "../src/utils/shell.ts";
import { createInMemoryModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";
import { createTestResourceLoader } from "./utilities.ts";

const rpcIo = vi.hoisted(() => ({
	outputLines: [] as string[],
	lineHandler: undefined as ((line: string) => void) | undefined,
}));

vi.mock("../src/core/output-guard.js", () => ({
	flushRawStdout: vi.fn(async () => {}),
	takeOverStdout: vi.fn(),
	waitForRawStdoutBackpressure: vi.fn(async () => {}),
	writeRawStdout: (line: string) => {
		rpcIo.outputLines.push(line);
	},
}));

vi.mock("../src/modes/interactive/theme/theme.js", () => ({ theme: {} }));

vi.mock("../src/utils/shell.js", async (importOriginal) => {
	const actual = await importOriginal<typeof Shell>();
	return { ...actual, killTrackedDetachedChildren: vi.fn(actual.killTrackedDetachedChildren) };
});

vi.mock("../src/modes/rpc/jsonl.js", () => ({
	attachJsonlLineReader: vi.fn((_stream: NodeJS.ReadableStream, onLine: (line: string) => void) => {
		rpcIo.lineHandler = onLine;
		return () => {};
	}),
	serializeJsonLine: (value: unknown) => `${JSON.stringify(value)}\n`,
}));

type OutputRecord = Record<string, unknown>;

function records(): OutputRecord[] {
	return rpcIo.outputLines
		.flatMap((line) => line.split("\n"))
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as OutputRecord);
}

async function waitForRecord(predicate: (record: OutputRecord) => boolean): Promise<OutputRecord> {
	let match: OutputRecord | undefined;
	await vi.waitFor(() => {
		match = records().find(predicate);
		expect(match).toBeDefined();
	});
	return match!;
}

async function send(line: object): Promise<void> {
	rpcIo.lineHandler!(JSON.stringify(line));
	await Promise.resolve();
}

const formRequest: ExtensionFormRequest = {
	title: "RPC form",
	description: "Form over the wire",
	fields: [
		{ kind: "text", id: "name", label: "Name", required: true },
		{ kind: "text", id: "token", label: "Token", secret: true },
	],
};

async function startRpcMode(): Promise<{
	runtimeHost: AgentSessionRuntime;
	cleanup: () => Promise<void>;
}> {
	const tempDir = join(tmpdir(), `openzen-rpc-form-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(tempDir, { recursive: true });

	const model = getModel("anthropic", "claude-sonnet-4-5");
	if (!model) throw new Error("Test model not found");

	const agent = new Agent({
		getApiKey: () => "test-key",
		initialState: { model, systemPrompt: "Test", tools: [] },
		streamFn: () => {
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() => stream.end());
			return stream;
		},
	});

	const sessionManager = SessionManager.inMemory();
	const settingsManager = SettingsManager.create(tempDir, tempDir);
	const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
	const modelRegistry = await createInMemoryModelRegistry(authStorage);
	const session = new AgentSession({
		agent,
		sessionManager,
		settingsManager,
		cwd: tempDir,
		agentDir: tempDir,
		modelRuntime: getModelRuntime(modelRegistry),
		resourceLoader: createTestResourceLoader(),
	});

	const runtimeHost = {
		session,
		newSession: vi.fn(async () => ({ cancelled: true })),
		switchSession: vi.fn(async () => ({ cancelled: true })),
		fork: vi.fn(async () => ({ cancelled: true, selectedText: "" })),
		dispose: vi.fn(async () => {}),
		setRebindSession: vi.fn(),
	} as unknown as AgentSessionRuntime;

	void runRpcMode(runtimeHost);
	await vi.waitFor(() => expect(rpcIo.lineHandler).toBeDefined());

	return {
		runtimeHost,
		cleanup: async () => {
			try {
				await session.abort();
			} catch {
				// ignore test cleanup failures
			}
			session.dispose();
			if (existsSync(tempDir)) rmSync(tempDir, { recursive: true });
		},
	};
}

function uiContext(runtimeHost: AgentSessionRuntime) {
	return runtimeHost.session.extensionRunner.getUIContext();
}

describe("RPC form capability", () => {
	beforeEach(() => {
		rpcIo.outputLines = [];
		rpcIo.lineHandler = undefined;
	});

	afterEach(() => {
		rpcIo.outputLines = [];
		rpcIo.lineHandler = undefined;
	});

	it("returns host_unsupported before the client declares form support", async () => {
		const { runtimeHost, cleanup } = await startRpcMode();
		try {
			const state = await uiContext(runtimeHost).form(formRequest);
			expect(state).toEqual({ status: "unavailable", reason: "host_unsupported" });
			expect(records().some((record) => record.method === "form")).toBe(false);
		} finally {
			await cleanup();
		}
	});

	it("declares support, serializes the request, and resolves the formResult", async () => {
		const { runtimeHost, cleanup } = await startRpcMode();
		try {
			await send({ id: "support", type: "set_ui_support", forms: true });
			const support = await waitForRecord(
				(record) => record.id === "support" && record.command === "set_ui_support",
			);
			expect(support).toMatchObject({ success: true, data: { forms: true } });

			await send({ id: "state", type: "get_state" });
			const state = await waitForRecord((record) => record.id === "state" && record.command === "get_state");
			expect((state.data as { uiFormAvailable: boolean }).uiFormAvailable).toBe(true);

			const pending = uiContext(runtimeHost).form(formRequest, { timeout: 5_000, timeoutAction: "cancel" });
			const request = await waitForRecord((record) => record.method === "form");

			expect(request).toMatchObject({
				type: "extension_ui_request",
				method: "form",
				form: formRequest,
				timeout: 5_000,
				timeoutAction: "cancel",
			});
			expect(JSON.parse(JSON.stringify(request))).toEqual(request);

			const formResult: ExtensionFormResult = {
				status: "submitted",
				values: { name: "Ada", token: "hunter2" },
				timedOut: false,
			};
			await send({ type: "extension_ui_response", id: request.id, formResult });

			await expect(pending).resolves.toEqual(formResult);
			expect(records().some((record) => record.method === "dismiss")).toBe(false);
		} finally {
			await cleanup();
		}
	});

	it("normalizes submitted values into a null-prototype record", async () => {
		const { runtimeHost, cleanup } = await startRpcMode();
		try {
			await send({ id: "support", type: "set_ui_support", forms: true });
			await waitForRecord((record) => record.id === "support" && record.command === "set_ui_support");

			const prototypeRequest: ExtensionFormRequest = {
				title: "Prototype",
				fields: [{ kind: "number", id: "constructor", label: "Count" }],
			};
			const pending = uiContext(runtimeHost).form(prototypeRequest);
			const request = await waitForRecord(
				(record) =>
					record.method === "form" && (record.form as ExtensionFormRequest | undefined)?.title === "Prototype",
			);
			await send({
				type: "extension_ui_response",
				id: request.id,
				formResult: { status: "submitted", values: {}, timedOut: false },
			});

			const result = await pending;
			expect(result.status).toBe("submitted");
			if (result.status === "submitted") {
				expect(Object.getPrototypeOf(result.values)).toBeNull();
				expect(Object.keys(result.values)).toEqual([]);
			}
		} finally {
			await cleanup();
		}
	});

	it("does not deliver a submitted formResult that violates the request", async () => {
		const { runtimeHost, cleanup } = await startRpcMode();
		try {
			await send({ id: "support", type: "set_ui_support", forms: true });
			await waitForRecord((record) => record.id === "support" && record.command === "set_ui_support");

			const pending = uiContext(runtimeHost).form(formRequest);
			const request = await waitForRecord((record) => record.method === "form");
			await send({
				type: "extension_ui_response",
				id: request.id,
				formResult: { status: "submitted", values: {}, timedOut: false },
			});

			await expect(pending).resolves.toEqual({ status: "cancelled", reason: "invalid" });
		} finally {
			await cleanup();
		}
	});

	it("maps a disabled select submission to cancelled/invalid", async () => {
		const { runtimeHost, cleanup } = await startRpcMode();
		try {
			await send({ id: "support", type: "set_ui_support", forms: true });
			await waitForRecord((record) => record.id === "support" && record.command === "set_ui_support");

			const selectRequest: ExtensionFormRequest = {
				title: "Disabled option",
				fields: [
					{
						kind: "select",
						id: "choice",
						label: "Choice",
						options: [
							{ value: "a", label: "A" },
							{ value: "b", label: "B", disabled: true },
						],
						defaultValue: "a",
					},
				],
			};
			const pending = uiContext(runtimeHost).form(selectRequest);
			const request = await waitForRecord((record) => record.method === "form");
			await send({
				type: "extension_ui_response",
				id: request.id,
				formResult: { status: "submitted", values: { choice: "b" }, timedOut: false },
			});

			await expect(pending).resolves.toEqual({ status: "cancelled", reason: "invalid" });
		} finally {
			await cleanup();
		}
	});

	it("maps a bare cancelled response to cancelled/user", async () => {
		const { runtimeHost, cleanup } = await startRpcMode();
		try {
			await send({ type: "set_ui_support", forms: true });
			await waitForRecord((record) => record.command === "set_ui_support");

			const pending = uiContext(runtimeHost).form(formRequest);
			const request = await waitForRecord((record) => record.method === "form");
			await send({ type: "extension_ui_response", id: request.id, cancelled: true });

			await expect(pending).resolves.toEqual({ status: "cancelled", reason: "user" });
		} finally {
			await cleanup();
		}
	});

	it("routes a cancelled response", async () => {
		const { runtimeHost, cleanup } = await startRpcMode();
		try {
			await send({ type: "set_ui_support", forms: true });
			await waitForRecord((record) => record.command === "set_ui_support");

			const pending = uiContext(runtimeHost).form(formRequest);
			const request = await waitForRecord((record) => record.method === "form");
			await send({
				type: "extension_ui_response",
				id: request.id,
				formResult: { status: "cancelled", reason: "user" },
			});

			await expect(pending).resolves.toEqual({ status: "cancelled", reason: "user" });
		} finally {
			await cleanup();
		}
	});

	it("cancels on the host timeout backstop and does not hang", async () => {
		const { runtimeHost, cleanup } = await startRpcMode();
		try {
			await send({ type: "set_ui_support", forms: true });
			await waitForRecord((record) => record.command === "set_ui_support");

			const pending = uiContext(runtimeHost).form(formRequest, { timeout: 20, timeoutAction: "submit" });
			const request = await waitForRecord((record) => record.method === "form");

			await expect(pending).resolves.toEqual({ status: "cancelled", reason: "timeout" });
			await expect(
				waitForRecord((record) => record.method === "dismiss" && record.id === request.id),
			).resolves.toMatchObject({ reason: "timeout" });
		} finally {
			await cleanup();
		}
	});

	it("rejects invalid requests before emitting a request", async () => {
		const { runtimeHost, cleanup } = await startRpcMode();
		try {
			await send({ type: "set_ui_support", forms: true });
			await waitForRecord((record) => record.command === "set_ui_support");

			await expect(
				uiContext(runtimeHost).form({
					title: "Invalid",
					fields: [
						{ kind: "text", id: "name", label: "Name" },
						{ kind: "text", id: "name", label: "Again" },
					],
				}),
			).rejects.toThrow(/duplicate/i);
			expect(records().some((record) => record.method === "form")).toBe(false);
		} finally {
			await cleanup();
		}
	});

	it("resolves abort when the signal aborts while the request is pending", async () => {
		const { runtimeHost, cleanup } = await startRpcMode();
		try {
			await send({ type: "set_ui_support", forms: true });
			await waitForRecord((record) => record.command === "set_ui_support");

			const controller = new AbortController();
			const pending = uiContext(runtimeHost).form(formRequest, { signal: controller.signal });
			const request = await waitForRecord((record) => record.method === "form");
			controller.abort();

			await expect(pending).resolves.toEqual({ status: "cancelled", reason: "abort" });
			await expect(
				waitForRecord((record) => record.method === "dismiss" && record.id === request.id),
			).resolves.toMatchObject({ reason: "abort" });
		} finally {
			await cleanup();
		}
	});
});
