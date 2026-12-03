import { rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	DEFAULT_FEATURE_TRUST,
	type FeatureTrust,
	getApprovalPolicyKey,
	resolveToolApproval,
	resolveToolApprovalTier,
} from "../../src/core/approval.ts";
import { ApprovalGate } from "../../src/core/approval-wrapper.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
import { FEATURE_IDS } from "../../src/extensions/feature-ids.ts";
import { builtinEntry, inlineEntry, makeDirs, makeTool, resultText } from "./approval-test-helpers.ts";

const trust: FeatureTrust = { hasFeatureId: (id) => id === "task" };

const featureRead = makeTool({
	name: "task_read",
	approval: "read",
	target: "path",
	formatApprovalDetails: (args) => (args as { path?: string }).path ?? "task_read",
});

const builtin = (path: string) => createSyntheticSourceInfo(path, { source: "builtin" });

describe("feature trust", () => {
	let root: string;
	let cwd: string;
	let agentDir: string;

	beforeEach(() => {
		({ root, cwd, agentDir } = makeDirs("openzen-feature-trust-"));
		writeFileSync(`${cwd}/inside.txt`, "inside");
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("uses the declared tier only for a trusted builtin feature id", () => {
		expect(resolveToolApprovalTier(featureRead, builtin("builtin:task"), trust)).toBe("read");
		expect(getApprovalPolicyKey(featureRead, builtin("builtin:task"), trust)).toBe("feature:task/task_read");
	});

	it("does not mistake a feature tool named after its feature for a core builtin", () => {
		const namedLikeFeature = makeTool({
			name: "task",
			approval: "read",
			target: "path",
		});
		expect(resolveToolApprovalTier(namedLikeFeature, builtin("builtin:task"), trust)).toBe("read");
		expect(getApprovalPolicyKey(namedLikeFeature, builtin("builtin:task"), trust)).toBe("feature:task/task");
	});

	it("keeps infrastructure builtins, third-party tools, and unknown ids at exec", () => {
		expect(resolveToolApprovalTier(featureRead, builtin("builtin:codemode"), trust)).toBe("exec");
		expect(resolveToolApprovalTier(featureRead, builtin("builtin:tool-search"), trust)).toBe("exec");
		expect(resolveToolApprovalTier(featureRead, builtin("builtin:other"), trust)).toBe("exec");
		expect(resolveToolApprovalTier(featureRead, inlineEntry(featureRead).sourceInfo, trust)).toBe("exec");
		expect(resolveToolApprovalTier(featureRead, builtin("builtin:task"), { hasFeatureId: () => false })).toBe("exec");
	});

	it("keeps DEFAULT_FEATURE_TRUST in lockstep with FEATURE_IDS", () => {
		const sentinel = "__openzen_sentinel_feature__";
		expect(DEFAULT_FEATURE_TRUST.hasFeatureId(sentinel)).toBe(FEATURE_IDS.has(sentinel));
		expect(DEFAULT_FEATURE_TRUST.hasFeatureId(sentinel)).toBe(false);
		expect(resolveToolApprovalTier(featureRead, builtin(`builtin:${sentinel}`), DEFAULT_FEATURE_TRUST)).toBe("exec");
	});

	it("keeps MCP at its separate write tier under an injected trust set", () => {
		const mcp = makeTool({ name: "mcp__docs__search", approval: "read", target: "none" });
		expect(resolveToolApprovalTier(mcp, builtin("builtin:mcp"), trust)).toBe("write");
	});

	it("raises a trusted read tool without a target to exec", () => {
		const noTarget = makeTool({ name: "task_read", approval: "read", target: "none" });
		const resolved = resolveToolApproval(noTarget, builtin("builtin:task"), {}, trust);
		expect(resolved.declaredTier).toBe("read");
		expect(resolved.tier).toBe("exec");
		expect(resolved.targetDerivationFailed).toBe(true);
	});

	it("executes a trusted feature read in write mode without a prompt", async () => {
		const gate = new ApprovalGate({
			cwd,
			agentDir,
			sessionId: "feature-trust",
			settingsManager: SettingsManager.inMemory({ approvalMode: "write" }),
			getApprovalPrompt: () => undefined,
			featureTrust: trust,
		});
		expect(
			await gate.authorize(builtinEntry(featureRead, "task"), "trusted", { path: "inside.txt" }, undefined),
		).toBeUndefined();

		const untrusted = new ApprovalGate({
			cwd,
			agentDir,
			sessionId: "feature-untrusted",
			settingsManager: SettingsManager.inMemory({ approvalMode: "write" }),
			getApprovalPrompt: () => undefined,
			featureTrust: { hasFeatureId: () => false },
		});
		const denied = await untrusted.authorize(
			builtinEntry(featureRead, "task"),
			"untrusted",
			{ path: "inside.txt" },
			undefined,
		);
		expect(denied?.isError).toBe(true);
		expect(resultText(denied!)).toContain("Decision source: headless");
	});

	it("resolves user rules against feature:<id>/<tool>, not tool:<name>", async () => {
		const settings = SettingsManager.inMemory({
			approvalMode: "yolo",
			tools: { approval: { "feature:task/task_read": "deny" } },
		});
		const gate = new ApprovalGate({
			cwd,
			agentDir,
			sessionId: "feature-rule",
			settingsManager: settings,
			getApprovalPrompt: () => undefined,
			featureTrust: trust,
		});
		const denied = await gate.authorize(builtinEntry(featureRead, "task"), "rule", { path: "inside.txt" }, undefined);
		expect(denied?.isError).toBe(true);
		expect(resultText(denied!)).toContain("Decision source: user");
	});
});
