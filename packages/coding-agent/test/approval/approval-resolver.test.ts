import { describe, expect, it } from "vitest";
import { type ApprovalRules, type ResolveApprovalInput, resolveApproval } from "../../src/core/approval.ts";

function rules(overrides: Partial<Record<keyof ApprovalRules, string[]>> = {}): ApprovalRules {
	return {
		allow: new Set(overrides.allow ?? []),
		prompt: new Set(overrides.prompt ?? []),
		deny: new Set(overrides.deny ?? []),
	};
}

function input(overrides: Partial<ResolveApprovalInput> = {}): ResolveApprovalInput {
	return {
		tier: "read",
		mode: "always-ask",
		policyKey: "builtin:read",
		toolName: "read",
		rules: rules(),
		restricted: false,
		granted: false,
		boundary: "workspace",
		approvalPromptAvailable: true,
		...overrides,
	};
}

describe("approval resolver order", () => {
	it("gives a tool deny absolute priority", () => {
		const outcome = resolveApproval(
			input({
				tier: "write",
				toolDeny: true,
				rules: rules({ deny: ["write"] }),
				granted: true,
				mode: "yolo",
			}),
		);
		expect(outcome).toMatchObject({ decision: "deny", source: "tool" });
	});

	it("gives a user deny priority over restriction, prompt, grant and mode", () => {
		const outcome = resolveApproval(
			input({
				tier: "write",
				toolName: "write",
				policyKey: "builtin:write",
				rules: rules({ deny: ["builtin:write"] }),
				restricted: true,
				granted: true,
				mode: "yolo",
			}),
		);
		expect(outcome).toMatchObject({ decision: "deny", source: "user", policyKey: "builtin:write" });
	});

	it("matches a user deny by tool name as well as policy key", () => {
		const outcome = resolveApproval(
			input({
				tier: "write",
				toolName: "write",
				policyKey: "builtin:write",
				rules: rules({ deny: ["write"] }),
				mode: "yolo",
			}),
		);
		expect(outcome).toMatchObject({ decision: "deny", source: "user" });
	});

	it("fails closed for write, exec and restricted reads after a setup failure", () => {
		for (const tier of ["write", "exec"] as const) {
			const outcome = resolveApproval(input({ tier, setupFailure: "broken rules" }));
			expect(outcome).toMatchObject({ decision: "deny", source: "setup" });
		}
		for (const boundary of ["restricted", "external"] as const) {
			const outsideRead = resolveApproval(input({ tier: "read", boundary, setupFailure: "broken rules" }));
			expect(outsideRead).toMatchObject({ decision: "deny", source: "setup" });
		}
	});

	it("keeps in-workspace reads usable after a setup failure", () => {
		const outcome = resolveApproval(input({ tier: "read", setupFailure: "broken rules" }));
		expect(outcome).toMatchObject({ decision: "allow" });
	});

	it("forces a non-rememberable prompt for a restricted folder", () => {
		const outcome = resolveApproval(input({ tier: "write", restricted: true, granted: true }));
		expect(outcome).toMatchObject({ decision: "prompt", source: "restriction", remember: false });
	});

	it("denies a restricted folder when no approval UI exists", () => {
		const outcome = resolveApproval(input({ tier: "write", restricted: true, approvalPromptAvailable: false }));
		expect(outcome).toMatchObject({ decision: "deny", source: "headless" });
	});

	it("prompts for an explicit user prompt even when a grant and yolo exist", () => {
		const outcome = resolveApproval(
			input({
				tier: "read",
				rules: rules({ prompt: ["builtin:read"] }),
				granted: true,
				mode: "yolo",
			}),
		);
		expect(outcome).toMatchObject({ decision: "prompt", source: "user", remember: true });
	});

	it("allows a matching session grant before the mode ceiling", () => {
		const outcome = resolveApproval(input({ tier: "exec", granted: true, mode: "always-ask" }));
		expect(outcome).toMatchObject({ decision: "allow", source: "grant" });
	});

	it("does not let an allow rule relax the mode", () => {
		const outcome = resolveApproval(
			input({ tier: "exec", rules: rules({ allow: ["builtin:bash"] }), mode: "always-ask" }),
		);
		expect(outcome).toMatchObject({ decision: "prompt", source: "mode" });
	});
});

describe("approval mode table", () => {
	it("always-ask allows an in-workspace read", () => {
		expect(resolveApproval(input()).decision).toBe("allow");
	});

	it("always-ask prompts for outside, sensitive, and external reads", () => {
		for (const boundary of ["restricted", "external"] as const) {
			expect(resolveApproval(input({ boundary }))).toMatchObject({
				decision: "prompt",
				source: "mode",
			});
		}
	});

	it("always-ask prompts for writes and exec", () => {
		expect(resolveApproval(input({ tier: "write" })).decision).toBe("prompt");
		expect(resolveApproval(input({ tier: "exec", toolName: "bash", policyKey: "builtin:bash" })).decision).toBe(
			"prompt",
		);
	});

	it("write mode allows writes and prompts for exec", () => {
		expect(resolveApproval(input({ tier: "write", mode: "write" })).decision).toBe("allow");
		expect(resolveApproval(input({ tier: "exec", mode: "write" })).decision).toBe("prompt");
	});

	it("write mode still prompts for outside and external reads", () => {
		for (const boundary of ["restricted", "external"] as const) {
			expect(resolveApproval(input({ tier: "read", boundary, mode: "write" }))).toMatchObject({
				decision: "prompt",
			});
		}
	});

	it("write mode allows workspace and restricted writes but prompts for external writes", () => {
		expect(resolveApproval(input({ tier: "write", boundary: "workspace", mode: "write" })).decision).toBe("allow");
		expect(resolveApproval(input({ tier: "write", boundary: "restricted", mode: "write" })).decision).toBe("allow");
		expect(resolveApproval(input({ tier: "write", boundary: "external", mode: "write" }))).toMatchObject({
			decision: "prompt",
			source: "mode",
		});
	});

	it("yolo allows every tier and boundary", () => {
		for (const tier of ["read", "write", "exec"] as const) {
			for (const boundary of ["workspace", "restricted", "external"] as const) {
				expect(resolveApproval(input({ tier, boundary, mode: "yolo" })).decision).toBe("allow");
			}
		}
	});

	it("turns every ask into a deny when no prompt is available", () => {
		for (const request of [
			input({ boundary: "restricted", approvalPromptAvailable: false }),
			input({ boundary: "external", approvalPromptAvailable: false }),
			input({ tier: "write", boundary: "external", approvalPromptAvailable: false }),
			input({ tier: "write", approvalPromptAvailable: false }),
			input({ tier: "exec", approvalPromptAvailable: false }),
		]) {
			expect(resolveApproval(request)).toMatchObject({ decision: "deny", source: "headless" });
		}
	});
});
