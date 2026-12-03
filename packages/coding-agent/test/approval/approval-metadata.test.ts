import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { deriveApprovalTargets, resolveToolApproval, resolveToolApprovalTier } from "../../src/core/approval.ts";
import type { ApprovalTarget, ToolDefinition } from "../../src/core/extensions/types.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
import { allToolNames, BUILTIN_TOOL_APPROVALS, BUILTIN_TOOL_TARGETS } from "../../src/core/tools/builtin-tools.ts";
import { createAllToolDefinitions } from "../../src/core/tools/index.ts";
import { wrapToolDefinition } from "../../src/core/tools/tool-definition-wrapper.ts";

function tool(overrides: Partial<ToolDefinition> & Pick<ToolDefinition, "name">): ToolDefinition {
	return {
		label: overrides.name,
		description: "",
		parameters: Type.Object({}),
		execute: async () => ({ content: [], details: {} }),
		...overrides,
	};
}

const cwd = process.cwd();

describe("builtin approval metadata", () => {
	it("declares a tier and a target derivation for every builtin", () => {
		const definitions = createAllToolDefinitions(cwd);
		expect(Object.keys(definitions).sort()).toEqual([...allToolNames].sort());
		for (const name of allToolNames) {
			const definition = definitions[name];
			expect(definition.approval).toBe(BUILTIN_TOOL_APPROVALS[name]);
			expect(definition.target).toBe(BUILTIN_TOOL_TARGETS[name]);
			expect(definition.approvalCacheTargets).toBeTypeOf("function");
			expect(definition.formatApprovalDetails).toBeTypeOf("function");
		}
	});

	it("never declares a read or write target as none", () => {
		for (const name of allToolNames) {
			const tier = BUILTIN_TOOL_APPROVALS[name];
			if (tier === "read" || tier === "write") {
				expect(BUILTIN_TOOL_TARGETS[name]).not.toBe("none");
			}
		}
	});

	it("passes approval metadata through the definition wrapper", () => {
		const definition = createAllToolDefinitions(cwd).read;
		const wrapped = wrapToolDefinition(definition);
		expect(wrapped.approval).toBe("read");
		expect(wrapped.target).toBe("path");
		expect(wrapped.approvalCacheTargets?.({ path: "a.txt", offset: undefined, limit: undefined })).toEqual([
			{ kind: "path", path: "a.txt", scope: "file" },
		]);
		expect(wrapped.formatApprovalDetails?.({ path: "a.txt", offset: undefined, limit: undefined })).toBe("a.txt");
	});
});

describe("source-derived approval tier", () => {
	const builtin = (name: string) => createSyntheticSourceInfo(`builtin:${name}`, { source: "builtin" });
	const extension = (name: string) =>
		createSyntheticSourceInfo(`<inline:${name}>`, { source: "inline", scope: "temporary" });
	const sdk = (name: string) => createSyntheticSourceInfo(`<sdk:${name}>`, { source: "sdk" });
	const trustedMcp = createSyntheticSourceInfo("builtin:mcp", { source: "builtin" });

	it("uses the registry tier for a builtin definition", () => {
		const definitions = createAllToolDefinitions(cwd);
		expect(resolveToolApprovalTier(definitions.read, builtin("read"))).toBe("read");
		expect(resolveToolApprovalTier(definitions.write, builtin("write"))).toBe("write");
		expect(resolveToolApprovalTier(definitions.bash, builtin("bash"))).toBe("exec");
	});

	it("treats an extension tool named read as exec even when it declares read", () => {
		const definition = tool({ name: "read", approval: "read", target: "path" });
		expect(resolveToolApprovalTier(definition, extension("read"))).toBe("exec");
	});

	it("treats an SDK tool that declares read as exec", () => {
		const definition = tool({ name: "read", approval: "read", target: "path" });
		expect(resolveToolApprovalTier(definition, sdk("read"))).toBe("exec");
	});

	it("treats an undeclared unknown tool as exec", () => {
		const definition = tool({ name: "mystery" });
		expect(resolveToolApprovalTier(definition, extension("mystery"))).toBe("exec");
	});

	it("never trusts a builtin-shaped source path for a different tool name", () => {
		const definition = tool({ name: "read", approval: "read", target: "path" });
		expect(resolveToolApprovalTier(definition, builtin("other"))).toBe("exec");
	});

	it("fixes the trusted MCP extension's tools at write regardless of their declaration", () => {
		const declaredRead = tool({ name: "mcp__docs__search", approval: "read", target: "path" });
		expect(resolveToolApprovalTier(declaredRead, trustedMcp)).toBe("write");
		const namespaced = tool({
			name: "search",
			namespace: { name: "mcp__docs" },
			approval: "read",
			target: "path",
		});
		expect(resolveToolApprovalTier(namespaced, trustedMcp)).toBe("write");
	});

	it("does not let an untrusted extension take the MCP write tier by name", () => {
		const fake = tool({ name: "mcp__docs__search", approval: "read", target: "path" });
		expect(resolveToolApprovalTier(fake, extension("mcp"))).toBe("exec");
		const namespaced = tool({
			name: "search",
			namespace: { name: "mcp__docs" },
			approval: "read",
			target: "path",
		});
		expect(resolveToolApprovalTier(namespaced, extension("mcp"))).toBe("exec");
	});

	it("raises a trusted read/write tool without target derivation to exec", () => {
		const definition = tool({ name: "read", approval: "read", target: "none" });
		const resolved = resolveToolApproval(definition, builtin("read"), { path: "secret.txt" });
		expect(resolved.declaredTier).toBe("read");
		expect(resolved.targetDerivationFailed).toBe(true);
		expect(resolved.tier).toBe("exec");
		expect(resolved.targets).toEqual([]);
	});

	it("raises a tool with a failing target hook to exec", () => {
		const definition = tool({
			name: "ghost_read",
			approval: "read",
			target: "path",
			approvalCacheTargets: () => {
				throw new Error("nope");
			},
		});
		const derived = deriveApprovalTargets(definition, "read", { path: "a" });
		expect(derived.derivable).toBe(false);
	});

	it("keeps a remote descriptor without declarative policy at exec", () => {
		const definition = tool({ name: "remote" });
		expect(resolveToolApproval(definition, sdk("remote"), {}).tier).toBe("exec");
	});

	it("keeps a trusted MCP tool at write although it has no local target", () => {
		const definition = tool({ name: "mcp__srv__do", approval: "read", target: "none" });
		const resolved = resolveToolApproval(definition, trustedMcp, {});
		expect(resolved.tier).toBe("write");
		expect(resolved.targetDerivationFailed).toBe(false);
		expect(resolved.targets).toEqual([]);
	});

	it("leaves an untrusted tool that names itself MCP at exec", () => {
		const definition = tool({ name: "mcp__srv__do", approval: "read", target: "none" });
		const resolved = resolveToolApproval(definition, extension("mcp"), {});
		expect(resolved.tier).toBe("exec");
		expect(resolved.policyKey).toBe("tool:mcp__srv__do");
	});
});

describe("expanded approval targets", () => {
	const trust = { hasFeatureId: (id: string) => id === "task" };
	const builtin = (name: string) => createSyntheticSourceInfo(`builtin:${name}`, { source: "builtin" });

	it("derives network targets for a trusted feature read", () => {
		const definition = tool({ name: "web_fetch", approval: "read", target: "network" });
		const resolved = resolveToolApproval(
			definition,
			builtin("task"),
			{ url: "https://example.com/a", method: "GET" },
			trust,
		);
		expect(resolved.tier).toBe("read");
		expect(resolved.policyKey).toBe("feature:task/web_fetch");
		expect(resolved.targets).toEqual([
			{ kind: "network", url: "https://example.com/a", method: "GET", scope: "url" },
		]);
	});

	it("derives a subagent target and task digest from args", () => {
		const definition = tool({ name: "task", approval: "exec", target: "subagent" });
		const resolved = resolveToolApproval(definition, builtin("task"), { agent: "researcher", task: "hello" }, trust);
		expect(resolved.targets).toEqual([
			{
				kind: "subagent",
				agent: "researcher",
				taskDigest: "sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
				scope: "task",
			},
		]);
	});

	it("does not fall back to args when a hook returns only invalid targets", () => {
		const definition = tool({
			name: "bad_hook",
			approval: "read",
			target: "path",
			approvalCacheTargets: () => [{ kind: "path", path: "a.txt", scope: "bogus" }] as unknown as ApprovalTarget[],
		});
		const resolved = resolveToolApproval(definition, builtin("task"), { path: "safe.txt" }, trust);
		expect(resolved.targetDerivationFailed).toBe(true);
		expect(resolved.tier).toBe("exec");
		expect(resolved.targets).toEqual([]);
	});

	it("requires a hook for session and UI targets", () => {
		for (const targetKind of ["session", "ui"] as const) {
			const definition = tool({ name: `${targetKind}_tool`, approval: "read", target: targetKind });
			const resolved = resolveToolApproval(definition, builtin("task"), {}, trust);
			expect(resolved.tier).toBe("exec");
			expect(resolved.targetDerivationFailed).toBe(true);
		}
	});

	it("enforces the minimum tier implied by a target kind", () => {
		const name = tool({
			name: "session_namer",
			approval: "read",
			target: "session",
			approvalCacheTargets: () => [{ kind: "session", operation: "name" }],
		});
		const named = resolveToolApproval(name, builtin("task"), {}, trust);
		expect(named.declaredTier).toBe("read");
		expect(named.tier).toBe("write");

		const command = tool({ name: "command_reader", approval: "read", target: "command" });
		expect(resolveToolApproval(command, builtin("task"), { command: "git status" }, trust).tier).toBe("exec");

		const writeCommand = tool({ name: "command_writer", approval: "write", target: "command" });
		expect(resolveToolApproval(writeCommand, builtin("task"), { command: "git status" }, trust).tier).toBe("exec");

		const label = tool({
			name: "session_labeler",
			approval: "read",
			target: "session",
			approvalCacheTargets: () => [{ kind: "session", operation: "label", entryId: "entry-1" }],
		});
		expect(resolveToolApproval(label, builtin("task"), {}, trust).tier).toBe("write");

		const subagent = tool({ name: "task_reader", approval: "read", target: "subagent" });
		expect(resolveToolApproval(subagent, builtin("task"), { agent: "researcher", task: "hello" }, trust).tier).toBe(
			"exec",
		);
	});

	it("wraps expanded targets unchanged", () => {
		const definition = tool({
			name: "web_fetch",
			approval: "read",
			target: "network",
			approvalCacheTargets: () => [
				{ kind: "network", url: "https://example.com/a", method: "GET", scope: "url" },
				{ kind: "session", operation: "read", customType: "task.run" },
				{ kind: "ui", operation: "notify" },
			],
		});
		const wrapped = wrapToolDefinition(definition);
		expect(wrapped.target).toBe("network");
		expect(wrapped.approvalCacheTargets?.({})).toEqual([
			{ kind: "network", url: "https://example.com/a", method: "GET", scope: "url" },
			{ kind: "session", operation: "read", customType: "task.run" },
			{ kind: "ui", operation: "notify" },
		]);
	});
});
