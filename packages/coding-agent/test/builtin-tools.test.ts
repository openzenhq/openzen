import { describe, expect, it } from "vitest";
import { allToolNames, BUILTIN_TOOL_APPROVALS } from "../src/core/tools/builtin-tools.ts";

describe("builtin tool approval registry", () => {
	it("declares an approval tier for every builtin tool", () => {
		expect(Object.keys(BUILTIN_TOOL_APPROVALS).sort()).toEqual([...allToolNames].sort());
		for (const tier of Object.values(BUILTIN_TOOL_APPROVALS)) {
			expect(["read", "write", "exec"]).toContain(tier);
		}
	});

	it("pins the declarative tier for each tool", () => {
		expect(BUILTIN_TOOL_APPROVALS).toEqual({
			read: "read",
			bash: "exec",
			powershell: "exec",
			edit: "write",
			write: "write",
			grep: "read",
			find: "read",
			ls: "read",
		});
	});
});
