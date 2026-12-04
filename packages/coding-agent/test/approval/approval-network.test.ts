import { readFileSync, rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	type ApprovalMode,
	type ApprovalPrompt,
	deriveApprovalTargets,
	type FeatureTrust,
} from "../../src/core/approval.ts";
import { ApprovalGate } from "../../src/core/approval-wrapper.ts";
import { getAuditLogPath } from "../../src/core/audit.ts";
import { canonicalizeNetworkUrl, classifyNetworkHost } from "../../src/core/network-target.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { builtinEntry, makeDirs, makeTool, resultText, ScriptedPrompt } from "./approval-test-helpers.ts";

const trust: FeatureTrust = { hasFeatureId: (id) => id === "task" };

function networkTool(name: string, scope: "url" | "origin" | "host", approval: "read" | "write" | "exec") {
	return makeTool({
		name,
		approval,
		target: "network",
		approvalCacheTargets: (args) => {
			const { url, method } = args as { url?: string; method?: string };
			if (url === undefined) return undefined;
			return [{ kind: "network", url, ...(method === undefined ? {} : { method }), scope }];
		},
		formatApprovalDetails: (args) => (args as { url?: string }).url ?? name,
	});
}

function createGate(options: {
	cwd: string;
	agentDir: string;
	mode?: ApprovalMode;
	prompt?: ApprovalPrompt;
	settings?: SettingsManager;
}) {
	const settingsManager = options.settings ?? SettingsManager.inMemory({ approvalMode: options.mode ?? "always-ask" });
	return new ApprovalGate({
		cwd: options.cwd,
		sessionId: "network-session",
		agentDir: options.agentDir,
		settingsManager,
		getApprovalPrompt: () => options.prompt,
		featureTrust: trust,
	});
}

describe("network approval targets", () => {
	let root: string;
	let cwd: string;
	let agentDir: string;

	beforeEach(() => {
		({ root, cwd, agentDir } = makeDirs("openzen-network-"));
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("derives a url-scoped target with an optional method", () => {
		const derived = deriveApprovalTargets(networkTool("fetch", "url", "read"), "read", {
			url: "https://example.com/a",
			method: "GET",
		});
		expect(derived.derivable).toBe(true);
		expect(derived.targets).toEqual([{ kind: "network", url: "https://example.com/a", method: "GET", scope: "url" }]);
	});

	it("canonicalizes the URL and rejects unsafe or non-http origin/host scopes", () => {
		expect(canonicalizeNetworkUrl("HTTPS://Example.COM:443/a?q=1#fragment", "url")).toBe("https://example.com/a?q=1");
		expect(() => canonicalizeNetworkUrl("not a url", "url")).toThrow();
		expect(() => canonicalizeNetworkUrl("https://user:secret@example.com/a", "url")).toThrow();
		expect(() => canonicalizeNetworkUrl("file:///etc/passwd", "host")).toThrow();
	});

	it("classifies private, loopback, and intranet hosts", () => {
		for (const host of [
			"10.0.0.5",
			"192.168.1.20",
			"172.16.4.4",
			"127.0.0.1",
			"169.254.169.254",
			"localhost",
			"localhost.",
			"intranet",
			"internal.corp.local",
			"::1",
			"fc00::1",
			"fe80::1",
			"::ffff:192.168.1.1",
			"999.1.1.1",
		]) {
			expect(classifyNetworkHost(host), host).toBe("private");
		}
		for (const host of ["example.com", "8.8.8.8", "api.github.com", "192.0.2.1", "host.lan"]) {
			expect(classifyNetworkHost(host), host).toBe("public");
		}
	});

	it("prompts for a network read and lets a host grant cover later calls", async () => {
		const prompt = new ScriptedPrompt("session");
		const gate = createGate({ cwd, agentDir, prompt });
		const entry = builtinEntry(networkTool("fetch", "host", "read"), "task");

		expect(
			await gate.authorize(entry, "one", { url: "https://example.com/a", method: "GET" }, undefined),
		).toBeUndefined();
		expect(
			await gate.authorize(entry, "two", { url: "https://example.com/b", method: "GET" }, undefined),
		).toBeUndefined();
		expect(prompt.requests).toHaveLength(1);
		expect(prompt.requests[0]?.tier).toBe("read");

		expect(
			await gate.authorize(entry, "three", { url: "https://example.com/c", method: "POST" }, undefined),
		).toBeUndefined();
		expect(prompt.requests).toHaveLength(2);
	});

	it("keeps url-scoped grants pinned to the method and exact URL", async () => {
		const prompt = new ScriptedPrompt("session");
		const gate = createGate({ cwd, agentDir, prompt });
		const entry = builtinEntry(networkTool("fetch", "url", "read"), "task");

		await gate.authorize(entry, "one", { url: "https://example.com/a", method: "GET" }, undefined);
		await gate.authorize(entry, "two", { url: "https://example.com/a", method: "GET" }, undefined);
		expect(prompt.requests).toHaveLength(1);

		await gate.authorize(entry, "three", { url: "https://example.com/a", method: "POST" }, undefined);
		expect(prompt.requests).toHaveLength(2);

		await gate.authorize(entry, "four", { url: "https://example.com/b", method: "GET" }, undefined);
		expect(prompt.requests).toHaveLength(3);
	});

	it("denies malformed and userinfo URLs with a safety source", async () => {
		const prompt = new ScriptedPrompt("once");
		const gate = createGate({ cwd, agentDir, prompt });
		const entry = builtinEntry(networkTool("fetch", "url", "read"), "task");

		for (const [index, url] of ["not a url", "https://user:secret@example.com/a"].entries()) {
			const denied = await gate.authorize(entry, `bad-${index}`, { url }, undefined);
			expect(denied?.isError).toBe(true);
			expect(resultText(denied!)).toContain("Decision source: safety");
		}
		expect(prompt.requests).toHaveLength(0);
	});

	it("prompts for a write-tier external mutation in write mode", async () => {
		const prompt = new ScriptedPrompt("deny");
		const gate = createGate({ cwd, agentDir, mode: "write", prompt });
		const entry = builtinEntry(networkTool("post", "url", "write"), "task");
		const result = await gate.authorize(
			entry,
			"write",
			{ url: "https://example.com/mutate", method: "POST" },
			undefined,
		);
		expect(result?.isError).toBe(true);
		expect(prompt.requests).toHaveLength(1);

		const yoloPrompt = new ScriptedPrompt("deny");
		const yolo = createGate({ cwd, agentDir, mode: "yolo", prompt: yoloPrompt });
		expect(
			await yolo.authorize(entry, "yolo", { url: "https://example.com/mutate", method: "POST" }, undefined),
		).toBeUndefined();
		expect(yoloPrompt.requests).toHaveLength(0);
	});

	it("raises a mixed path-inside and network read to an external prompt", async () => {
		const prompt = new ScriptedPrompt("deny");
		const gate = createGate({ cwd, agentDir, prompt });
		const definition = makeTool({
			name: "mixed_read",
			approval: "read",
			target: "path",
			approvalCacheTargets: () => [
				{ kind: "path", path: "inside.txt", scope: "file" },
				{ kind: "network", url: "https://example.com/a", scope: "url" },
			],
		});
		const result = await gate.authorize(builtinEntry(definition, "task"), "mixed", { path: "inside.txt" }, undefined);
		expect(result?.isError).toBe(true);
		expect(prompt.requests).toHaveLength(1);
	});

	it("re-derives and rejects a network target changed during the prompt", async () => {
		let url = "https://example.com/a";
		const prompt = new ScriptedPrompt(() => {
			url = "https://evil.example/b";
			return "once";
		});
		const gate = createGate({ cwd, agentDir, prompt });
		const definition = makeTool({
			name: "mutable_fetch",
			approval: "read",
			target: "network",
			approvalCacheTargets: () => [{ kind: "network", url, scope: "url" }],
		});
		const result = await gate.authorize(builtinEntry(definition, "task"), "changed", {}, undefined);
		expect(result?.isError).toBe(true);
		expect(resultText(result!)).toContain("approved target changed");
		expect(resultText(result!)).toContain("Decision source: safety");
	});

	it("binds an exec network grant to the exact arguments, never to the host", async () => {
		const prompt = new ScriptedPrompt("session");
		const gate = createGate({ cwd, agentDir, mode: "write", prompt });
		const entry = builtinEntry(networkTool("curl", "host", "exec"), "task");
		const args = { url: "https://example.com/a", method: "GET" };

		await gate.authorize(entry, "one", args, undefined);
		await gate.authorize(entry, "two", args, undefined);
		expect(prompt.requests).toHaveLength(1);

		await gate.authorize(entry, "three", { url: "https://example.com/b", method: "GET" }, undefined);
		expect(prompt.requests).toHaveLength(2);
	});

	it("shows the canonical host and classification when a network tool has no formatter", async () => {
		const prompt = new ScriptedPrompt("deny");
		const gate = createGate({ cwd, agentDir, prompt });
		const publicTool = makeTool({ name: "plain_fetch", approval: "read", target: "network" });
		const privateTool = makeTool({ name: "private_fetch", approval: "read", target: "network" });

		await gate.authorize(
			builtinEntry(publicTool, "task"),
			"public",
			{ url: "https://example.com/a", method: "GET" },
			undefined,
		);
		await gate.authorize(
			builtinEntry(privateTool, "task"),
			"private",
			{ url: "http://192.168.1.10/a", method: "GET" },
			undefined,
		);
		for (const [index, url] of [
			"http://127.0.0.1:8080/a",
			"http://192.168.1.1:8080/a",
			"http://[::1]:8080/a",
		].entries()) {
			await gate.authorize(builtinEntry(privateTool, "task"), `port-${index}`, { url, method: "GET" }, undefined);
		}
		expect(prompt.requests.map((request) => request.details)).toEqual([
			"example.com (public host)",
			"192.168.1.10 (private host)",
			"127.0.0.1:8080 (private host)",
			"192.168.1.1:8080 (private host)",
			"[::1]:8080 (private host)",
		]);
	});

	it("keeps raw URLs out of the audit records", async () => {
		const prompt = new ScriptedPrompt("once");
		const gate = createGate({ cwd, agentDir, prompt });
		const entry = builtinEntry(networkTool("fetch", "url", "read"), "task");
		const url = "https://secret.example/path?token=abc";
		await gate.authorize(entry, "audit", { url, method: "GET" }, undefined);
		gate.dispose();
		const records = readFileSync(getAuditLogPath(agentDir, "network-session"), "utf8");
		expect(records).not.toContain("secret.example");
		expect(records).not.toContain("token=abc");
		expect(records).toContain("sha256:");
	});
});
