import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalChoice, ApprovalPrompt, ApprovalPromptRequest } from "../../src/core/approval.ts";
import { ApprovalGate, type ApprovalToolEntry } from "../../src/core/approval-wrapper.ts";
import { SETTINGS_DEFAULTS } from "../../src/core/settings-defaults.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
import { createAllToolDefinitions } from "../../src/core/tools/index.ts";

class Prompt implements ApprovalPrompt {
	readonly requests: ApprovalPromptRequest[] = [];
	available = true;
	private readonly choice: ApprovalChoice;

	constructor(choice: ApprovalChoice = "once") {
		this.choice = choice;
	}

	isAvailable(): boolean {
		return this.available;
	}

	async request(request: ApprovalPromptRequest): Promise<ApprovalChoice> {
		this.requests.push(request);
		return this.choice;
	}
}

function text(result: { content: { type: string; text?: string }[] }): string {
	return result.content
		.filter(
			(block): block is { type: "text"; text: string } => block.type === "text" && typeof block.text === "string",
		)
		.map((block) => block.text)
		.join("\n");
}

describe("approval modes and read boundary", () => {
	let root: string;
	let cwd: string;
	let home: string;
	let outside: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "openzen-approval-modes-"));
		cwd = join(root, "workspace");
		home = join(root, "home");
		outside = join(root, "outside");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(join(home, ".ssh"), { recursive: true });
		mkdirSync(join(home, ".aws"), { recursive: true });
		mkdirSync(outside, { recursive: true });
		writeFileSync(join(cwd, "inside.txt"), "inside");
		writeFileSync(join(cwd, ".env"), "TOKEN=secret");
		writeFileSync(join(home, ".ssh", "id_rsa"), "private");
		writeFileSync(join(home, ".aws", "credentials"), "cloud");
		writeFileSync(join(outside, "outside.txt"), "outside");
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	function entries(): {
		read: ApprovalToolEntry;
		write: ApprovalToolEntry;
		bash: ApprovalToolEntry;
	} {
		const definitions = createAllToolDefinitions(cwd);
		return {
			read: {
				definition: definitions.read,
				sourceInfo: createSyntheticSourceInfo("builtin:read", { source: "builtin" }),
			},
			write: {
				definition: definitions.write,
				sourceInfo: createSyntheticSourceInfo("builtin:write", { source: "builtin" }),
			},
			bash: {
				definition: definitions.bash,
				sourceInfo: createSyntheticSourceInfo("builtin:bash", { source: "builtin" }),
			},
		};
	}

	function gate(
		options: { mode?: "always-ask" | "write" | "yolo"; prompt?: ApprovalPrompt; settings?: SettingsManager } = {},
	): ApprovalGate {
		const settingsManager =
			options.settings ?? SettingsManager.inMemory(options.mode === undefined ? {} : { approvalMode: options.mode });
		return new ApprovalGate({
			cwd,
			homeDir: home,
			sessionId: "mode-session",
			agentDir: join(root, "agent"),
			settingsManager,
			getApprovalPrompt: () => options.prompt,
		});
	}

	it("defaults to always-ask in runtime defaults and the generated schema", () => {
		expect(SETTINGS_DEFAULTS.approvalMode).toBe("always-ask");
		const schemaPath = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "schemas", "settings.schema.json");
		const schema = JSON.parse(readFileSync(schemaPath, "utf8")) as {
			properties?: Record<string, { default?: unknown; properties?: Record<string, unknown> }>;
		};
		expect(schema.properties?.approvalMode?.default).toBe("always-ask");
		expect(schema.properties?.tools?.properties?.approval).toBeDefined();
	});

	it("allows an in-workspace read headless and denies outside or sensitive reads", async () => {
		const target = entries();
		const noPrompt = gate();
		expect(await noPrompt.authorize(target.read, "read-1", { path: "inside.txt" }, undefined)).toBeUndefined();

		const outsideResult = await noPrompt.authorize(
			target.read,
			"read-2",
			{ path: join(outside, "outside.txt") },
			undefined,
		);
		expect(outsideResult?.isError).toBe(true);
		expect(text(outsideResult!)).toContain("Decision source: headless");

		const sensitive = await noPrompt.authorize(target.read, "read-3", { path: ".env" }, undefined);
		expect(sensitive?.isError).toBe(true);
		expect(text(sensitive!)).toContain("Decision source: headless");
	});

	it("prompts interactively for outside and sensitive reads", async () => {
		const prompt = new Prompt("once");
		const interactive = gate({ prompt });
		const target = entries();
		expect(await interactive.authorize(target.read, "read-1", { path: ".env" }, undefined)).toBeUndefined();
		expect(
			await interactive.authorize(target.read, "read-2", { path: join(outside, "outside.txt") }, undefined),
		).toBeUndefined();
		expect(prompt.requests.map((request) => request.toolName)).toEqual(["read", "read"]);
	});

	it("denies write and exec headless, and prompts for them interactively", async () => {
		const target = entries();
		const headless = gate();
		expect(
			(await headless.authorize(target.write, "write-1", { path: "inside.txt", content: "x" }, undefined))?.isError,
		).toBe(true);
		expect((await headless.authorize(target.bash, "exec-1", { command: "git status" }, undefined))?.isError).toBe(
			true,
		);

		const prompt = new Prompt("once");
		const interactive = gate({ prompt });
		expect(
			await interactive.authorize(target.write, "write-2", { path: "inside.txt", content: "x" }, undefined),
		).toBeUndefined();
		expect(await interactive.authorize(target.bash, "exec-2", { command: "git status" }, undefined)).toBeUndefined();
		expect(prompt.requests.map((request) => request.tier)).toEqual(["write", "exec"]);
	});

	it("write mode allows writes without a prompt and still asks for exec", async () => {
		const prompt = new Prompt("once");
		const writeMode = gate({ mode: "write", prompt });
		const target = entries();
		expect(
			await writeMode.authorize(target.write, "write-1", { path: "inside.txt", content: "x" }, undefined),
		).toBeUndefined();
		expect(await writeMode.authorize(target.bash, "exec-1", { command: "git status" }, undefined)).toBeUndefined();
		expect(prompt.requests.map((request) => request.tier)).toEqual(["exec"]);
	});

	it("yolo allows every tier without asking", async () => {
		const prompt = new Prompt("deny");
		const yolo = gate({ mode: "yolo", prompt });
		const target = entries();
		expect(await yolo.authorize(target.read, "read-1", { path: ".env" }, undefined)).toBeUndefined();
		expect(await yolo.authorize(target.write, "write-1", { path: "x.txt", content: "x" }, undefined)).toBeUndefined();
		expect(await yolo.authorize(target.bash, "exec-1", { command: "git status" }, undefined)).toBeUndefined();
		expect(prompt.requests).toHaveLength(0);
	});

	it("lets a process override win over settings in headless mode", async () => {
		const settingsManager = SettingsManager.inMemory({ approvalMode: "always-ask" });
		settingsManager.setApprovalModeOverride("yolo");
		const headless = gate({ settings: settingsManager });
		const target = entries();

		expect(
			await headless.authorize(target.write, "write-1", { path: "inside.txt", content: "x" }, undefined),
		).toBeUndefined();
		expect(await headless.authorize(target.bash, "exec-1", { command: "git status" }, undefined)).toBeUndefined();
	});

	it("denies instead of prompting when approval support is not declared", async () => {
		const prompt = new Prompt("once");
		prompt.available = false;
		const undeclared = gate({ prompt });
		const result = await undeclared.authorize(
			entries().write,
			"write-1",
			{ path: "inside.txt", content: "x" },
			undefined,
		);
		expect(result?.isError).toBe(true);
		expect(text(result!)).toContain("Decision source: headless");
		expect(prompt.requests).toHaveLength(0);
	});

	it("does not let a project allow override a global deny", async () => {
		mkdirSync(join(cwd, ".openzen"), { recursive: true });
		writeFileSync(
			join(cwd, ".openzen", "settings.json"),
			JSON.stringify({ approvalMode: "yolo", tools: { approval: { "builtin:write": "allow" } } }),
		);
		const agentDir = join(root, "agent");
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ tools: { approval: { "builtin:write": "deny" } } }),
		);
		const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
		const result = await gate({ settings: settingsManager }).authorize(
			entries().write,
			"write-1",
			{ path: "inside.txt", content: "x" },
			undefined,
		);
		expect(result?.isError).toBe(true);
		expect(text(result!)).toContain("Decision source: user");
	});

	it("ignores project approval settings without project trust", async () => {
		mkdirSync(join(cwd, ".openzen"), { recursive: true });
		writeFileSync(
			join(cwd, ".openzen", "settings.json"),
			JSON.stringify({ approvalMode: "yolo", tools: { approval: { "builtin:read": "deny" } } }),
		);
		const agentDir = join(root, "agent");
		mkdirSync(agentDir, { recursive: true });
		const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
		expect(settingsManager.getApprovalMode()).toBe("always-ask");
		expect(settingsManager.getApprovalRules()).toEqual({});
	});

	it("keeps home SSH and AWS credentials behind a prompt", async () => {
		const prompt = new Prompt("once");
		const interactive = gate({ prompt });
		const target = entries();
		const ssh = join(home, ".ssh", "id_rsa");
		const aws = join(home, ".aws", "credentials");
		expect(await interactive.authorize(target.read, "read-1", { path: ssh }, undefined)).toBeUndefined();
		expect(await interactive.authorize(target.read, "read-2", { path: aws }, undefined)).toBeUndefined();
		expect(prompt.requests).toHaveLength(2);

		const headless = gate();
		expect((await headless.authorize(target.read, "read-3", { path: ssh }, undefined))?.isError).toBe(true);
		expect((await headless.authorize(target.read, "read-4", { path: aws }, undefined))?.isError).toBe(true);
		expect((await headless.authorize(target.read, "read-5", { path: "~/.ssh/id_rsa" }, undefined))?.isError).toBe(
			true,
		);
	});

	it.skipIf(process.platform === "win32")("does not let a workspace symlink bypass the boundary", async () => {
		symlinkSync(join(home, ".ssh"), join(cwd, "ssh-link"));
		const headless = gate();
		const result = await headless.authorize(entries().read, "read-1", { path: "ssh-link/id_rsa" }, undefined);
		expect(result?.isError).toBe(true);
		expect(text(result!)).toContain("Decision source: headless");
	});

	it.skipIf(process.platform !== "win32")(
		"does not let case or trailing-dot aliases bypass the boundary",
		async () => {
			const headless = gate();
			const target = entries();
			mkdirSync(join(cwd, "sub"), { recursive: true });
			writeFileSync(join(cwd, "sub", ".ENV"), "case");
			for (const path of [join(cwd, "sub", ".ENV"), join(cwd, ".env. ")]) {
				const result = await headless.authorize(target.read, `read-${path}`, { path }, undefined);
				expect(result?.isError).toBe(true);
			}
		},
	);
});
