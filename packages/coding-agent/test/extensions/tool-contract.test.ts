import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import type { ToolDefinition } from "../../src/core/extensions/types.ts";
import { wrapToolDefinition } from "../../src/core/tools/tool-definition-wrapper.ts";
import { createHarness, createHarnessWithExtensions } from "../test-harness.ts";

const parameters = Type.Object({ path: Type.Optional(Type.String()) });

function definedTool(): ToolDefinition<typeof parameters> {
	return {
		name: "contract_tool",
		label: "Contract tool",
		description: "Every retained product field.",
		promptSnippet: "contract",
		promptGuidelines: ["keep the contract"],
		parameters,
		constrainedSampling: false,
		renderShell: "self",
		prepareArguments: (args) => args as { path?: string },
		outputSchema: Type.Object({ ok: Type.Boolean() }),
		exposure: "model-only",
		namespace: { name: "contract", aliases: ["c"] },
		reachesTools: () => "all",
		annotations: { readOnlyHint: true },
		approval: { tier: "read", reason: "read only", policyKey: "custom" },
		target: "path",
		formatApprovalDetails: (args) => args.path ?? "contract",
		approvalCacheTargets: (args) =>
			args.path === undefined ? undefined : [{ kind: "path", path: args.path, scope: "file" }],
		approvalRestrictionPaths: () => [],
		defaultActive: false,
		prepareLoadout: () => ({ descriptions: { contract_tool: "contract" } }),
		executionMode: "sequential",
		execute: async () => ({ content: [], details: {} }),
		renderCall: () => ({ render: () => [], invalidate: () => {} }),
		renderResult: () => ({ render: () => [], invalidate: () => {} }),
	};
}

type RejectedReferenceField =
	| "openArgStream"
	| "speculation"
	| "interruptible"
	| "handlesToolInterrupt"
	| "lenientArgValidation"
	| "readsSkillUris"
	| "deferrable"
	| "docTopics"
	| "legacyName"
	| "shellEnv"
	| "onSession"
	| "providerMetadata"
	| "useless"
	| "noop";

type Extracted<T, K extends PropertyKey> = Extract<K, keyof T>;

describe("tool contract", () => {
	it("retains every product field and copies declarative approval metadata", () => {
		const definition = definedTool();
		for (const field of [
			"promptSnippet",
			"promptGuidelines",
			"constrainedSampling",
			"renderShell",
			"prepareArguments",
			"outputSchema",
			"exposure",
			"namespace",
			"reachesTools",
			"annotations",
			"approval",
			"target",
			"formatApprovalDetails",
			"approvalCacheTargets",
			"approvalRestrictionPaths",
			"defaultActive",
			"prepareLoadout",
			"executionMode",
			"execute",
			"renderCall",
			"renderResult",
		] as const) {
			expect(definition[field]).toBeDefined();
		}

		const wrapped = wrapToolDefinition(definition);
		expect(wrapped.approval).toEqual({ tier: "read", reason: "read only", policyKey: "custom" });
		expect(wrapped.target).toBe("path");
		expect(wrapped.formatApprovalDetails?.({ path: "a.txt" })).toBe("a.txt");
		expect(wrapped.approvalCacheTargets?.({ path: "a.txt" })).toEqual([
			{ kind: "path", path: "a.txt", scope: "file" },
		]);
		expect(wrapped.approvalRestrictionPaths?.({})).toEqual([]);
	});

	it("does not adopt oh-my-pi or senpi runtime fields", () => {
		type RejectedFieldPresent = Extracted<ToolDefinition, RejectedReferenceField>;
		const noRejectedFields: RejectedFieldPresent extends never ? true : false = true;
		expect(noRejectedFields).toBe(true);
	});

	it("exposes approval and target through getAllTools()", async () => {
		const harness = await createHarness({ settings: { approvalMode: "yolo" } });
		try {
			const read = harness.session.getAllTools().find((tool) => tool.name === "read");
			expect(read).toMatchObject({ approval: "read", target: "path" });
		} finally {
			harness.cleanup();
		}

		const extended = await createHarnessWithExtensions({
			extensionFactories: [
				(pi) => {
					pi.registerTool({
						name: "network_read",
						label: "Network read",
						description: "",
						parameters: Type.Object({ url: Type.String() }),
						approval: "read",
						target: "network",
						execute: async () => ({ content: [], details: {} }),
					});
				},
			],
		});
		try {
			const tool = extended.session.getAllTools().find((candidate) => candidate.name === "network_read");
			expect(tool).toMatchObject({ approval: "read", target: "network" });
		} finally {
			extended.cleanup();
		}
	});
});
