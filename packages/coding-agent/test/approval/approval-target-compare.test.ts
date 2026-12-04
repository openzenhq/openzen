import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import type { ResolvedApprovalTarget } from "../../src/core/approval.ts";
import { sameTargets } from "../../src/core/approval-wrapper.ts";
import { PathBoundary } from "../../src/core/path-boundary.ts";

describe("approval target comparison", () => {
	it("treats an unknown target kind as different", () => {
		const boundary = new PathBoundary({ workspaceRoots: [process.cwd()], homeDir: homedir() });
		const unknown = { kind: "future" } as unknown as ResolvedApprovalTarget;

		expect(sameTargets([unknown], [unknown], boundary)).toBe(false);
	});
});
