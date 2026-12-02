import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { access, writeFile as fsWriteFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@openzenhq/pi-ai";
import { type JsonRpcRequest, LATEST_PROTOCOL_VERSION } from "@openzenhq/pi-mcp";
import { createInMemoryTransportPair } from "@openzenhq/pi-mcp/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "../../src/core/session-manager.ts";
import { createEditToolDefinition } from "../../src/core/tools/edit.ts";
import { wrapToolDefinition } from "../../src/core/tools/tool-definition-wrapper.ts";
import { createMcpExtension } from "../../src/extensions/mcp/index.ts";
import {
	createHarness,
	createTestUiContext,
	getAssistantTexts,
	getMessageText,
	getToolResult,
	type Harness,
} from "../suite/harness.ts";
import { assistantMsg, userMsg } from "../utilities.ts";

const harnesses: Harness[] = [];
const temporaryDirectories: string[] = [];

async function harness(options: Parameters<typeof createHarness>[0] = {}): Promise<Harness> {
	const created = await createHarness(options);
	harnesses.push(created);
	return created;
}

function tempDirectory(): string {
	const directory = mkdtempSync(join(tmpdir(), "openzen-smoke-"));
	temporaryDirectories.push(directory);
	return directory;
}

/** A minimal in-memory MCP server exposing one `echo` tool. */
function createEchoMcpServer(calls: string[]) {
	const pair = createInMemoryTransportPair();
	pair.server.onMessage((message) => {
		if (!("id" in message) || !("method" in message)) return;
		const request = message as JsonRpcRequest;
		const method = request.method;
		let result: unknown;
		if (method === "initialize") {
			result = {
				protocolVersion: LATEST_PROTOCOL_VERSION,
				capabilities: { tools: {} },
				serverInfo: { name: "smoke", version: "1.0.0" },
			};
		} else if (method === "tools/list") {
			result = {
				tools: [
					{
						name: "echo",
						description: "Echo the input.",
						inputSchema: {
							type: "object",
							properties: { text: { type: "string" } },
							required: ["text"],
						},
					},
				],
			};
		} else if (method === "tools/call") {
			const params = request.params as { name: string; arguments?: { text?: string } };
			calls.push(`${params.name}:${params.arguments?.text ?? ""}`);
			result = { content: [{ type: "text", text: `echo:${params.arguments?.text ?? ""}` }] };
		} else {
			result = {};
		}
		queueMicrotask(() => void pair.server.send({ jsonrpc: "2.0", id: request.id, result }));
	});
	void pair.server.start();
	return pair;
}

afterEach(() => {
	while (harnesses.length > 0) harnesses.pop()?.cleanup();
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
	vi.restoreAllMocks();
});

describe("smoke tasks", () => {
	it("runs a tool loop and reports the tool result to the user", async () => {
		const session = await harness();
		writeFileSync(join(session.tempDir, "note.txt"), "hello smoke");
		session.setResponses([
			fauxAssistantMessage([fauxToolCall("read", { path: "note.txt" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("read it"),
		]);

		await session.session.prompt("read note.txt");

		expect(getMessageText(getToolResult(session, "read"))).toContain("hello smoke");
		expect(getAssistantTexts(session).at(-1)).toBe("read it");
	});

	it("denies a write without an approval-capable UI and does not touch the file", async () => {
		const session = await harness({ settings: { approvalMode: "always-ask" } });
		session.setResponses([
			fauxAssistantMessage([fauxToolCall("write", { path: "denied.txt", content: "x" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("done"),
		]);

		await session.session.prompt("write denied.txt");

		const result = getToolResult(session, "write");
		expect(result.isError).toBe(true);
		expect(getMessageText(result)).toContain("[permission_denied]");
		expect(existsSync(join(session.tempDir, "denied.txt"))).toBe(false);
	});

	it("rejects a stale edit with the stable stale_file code", async () => {
		const session = await harness();
		const target = join(session.tempDir, "edited.txt");
		writeFileSync(target, "original text");
		let changed = false;
		const edit = wrapToolDefinition(
			createEditToolDefinition(session.tempDir, {
				operations: {
					readFile: async (path) => {
						const buffer = await readFile(path);
						if (!changed) {
							changed = true;
							await fsWriteFile(path, "externally changed text");
						}
						return buffer;
					},
					writeFile: (path, content) => fsWriteFile(path, content, "utf-8"),
					access: (path) => access(path),
				},
			}),
		);
		const editSession = await harness({ tools: [edit], initialActiveToolNames: ["edit"] });
		editSession.setResponses([
			fauxAssistantMessage(
				[fauxToolCall("edit", { path: "edited.txt", edits: [{ oldText: "original", newText: "ours" }] })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("done"),
		]);

		await editSession.session.prompt("edit the file");

		const result = getToolResult(editSession, "edit");
		expect(result.isError).toBe(true);
		expect(getMessageText(result)).toContain("[stale_file]");
		expect(await readFile(target, "utf-8")).toBe("externally changed text");
	});

	it("resumes a persisted session with its transcript intact", async () => {
		const root = tempDirectory();
		const sessionDir = join(root, "sessions");
		const first = SessionManager.create(root, sessionDir);
		first.appendMessage(userMsg("hello resume"));
		first.appendMessage(assistantMsg("resumed reply"));
		const file = first.getSessionFile();
		expect(file).toBeDefined();
		first.dispose();

		const reopened = SessionManager.open(file!, sessionDir);
		try {
			const context = reopened.buildSessionContext();
			expect(getMessageText(context.messages[0])).toContain("hello resume");
			expect(getMessageText(context.messages[1])).toContain("resumed reply");
		} finally {
			reopened.dispose();
		}
	});

	it("reads a nested path with spaces, including Windows separators on win32", async () => {
		const session = await harness();
		const directory = join(session.tempDir, "dir with spaces");
		mkdirSync(directory, { recursive: true });
		const target = join(directory, "note.txt");
		writeFileSync(target, "windows path content");
		if (process.platform === "win32") expect(target).toContain("\\");
		else expect(target).toContain("/");
		session.setResponses([
			fauxAssistantMessage([fauxToolCall("read", { path: target })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);

		await session.session.prompt("read the nested file");

		expect(getMessageText(getToolResult(session, "read"))).toContain("windows path content");
	});

	it("calls an in-memory MCP tool without network access", async () => {
		const calls: string[] = [];
		const session = await harness({
			initialActiveToolNames: [],
			extensionFactories: [
				createMcpExtension({
					loadConfig: () => ({
						servers: [
							{
								name: "smoke",
								config: { url: "http://unused.invalid", exposure: "direct" },
								source: "test",
							},
						],
						errors: [],
					}),
					createTransport: () => createEchoMcpServer(calls).client,
				}),
			],
		});
		await session.session.bindExtensions({ uiContext: createTestUiContext() });
		await vi.waitFor(
			() => expect(session.session.getAllTools().some((tool) => tool.name === "mcp__smoke__echo")).toBe(true),
			{ timeout: 5_000 },
		);
		session.session.setActiveToolsByName(["mcp__smoke__echo"]);
		session.setResponses([
			fauxAssistantMessage([fauxToolCall("mcp__smoke__echo", { text: "hi" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);

		await session.session.prompt("use the MCP tool");

		expect(getMessageText(getToolResult(session, "mcp__smoke__echo"))).toBe("echo:hi");
		expect(calls).toEqual(["echo:hi"]);
	});
});
