import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@openzenhq/pi-agent-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFindTool } from "../../src/core/tools/index.ts";
import { pathExists } from "../../src/core/tools/path-utils.ts";
import { createHarness } from "../test-harness.ts";

function resultText(result: Awaited<ReturnType<AgentTool["execute"]>>): string {
	return result.content
		.filter((block): block is { type: "text"; text: string } => block.type === "text")
		.map((block) => block.text)
		.join("\n");
}

describe("grep, find and ls result filtering", () => {
	let outside: string;

	beforeEach(() => {
		outside = mkdtempSync(join(tmpdir(), "openzen-search-outside-"));
		writeFileSync(join(outside, "outside.txt"), "TOKEN=outside");
	});

	afterEach(() => {
		rmSync(outside, { recursive: true, force: true });
	});

	it("drops sensitive and outside entries from grep, find and ls", async () => {
		const harness = await createHarness({ settings: { approvalMode: "yolo" } });
		try {
			const dir = harness.tempDir;
			mkdirSync(join(dir, "sub"), { recursive: true });
			writeFileSync(join(dir, "normal.txt"), "TOKEN=visible");
			writeFileSync(join(dir, ".env"), "TOKEN=secret");
			writeFileSync(join(dir, ".hidden"), "hidden");
			writeFileSync(join(dir, "sub", "normal.txt"), "TOKEN=nested");
			let linked = false;
			try {
				symlinkSync(join(outside, "outside.txt"), join(dir, "outside-link.txt"));
				linked = true;
			} catch {
				// Symlink creation may be unavailable without privileges; the other assertions still run.
			}

			harness.session.setActiveToolsByName([...harness.session.getActiveToolNames(), "grep", "ls"]);
			const grep = harness.session.agent.state.tools.find((tool) => tool.name === "grep");
			if (!grep) throw new Error("grep tool missing");
			const grepOutput = resultText(await grep.execute("grep-1", { pattern: "TOKEN", path: "." }));
			expect(grepOutput).toContain("normal.txt");
			expect(grepOutput).toContain("TOKEN=visible");
			expect(grepOutput).toContain("TOKEN=nested");
			expect(grepOutput).not.toContain(".env");
			expect(grepOutput).not.toContain("secret");
			expect(grepOutput).not.toContain("outside");

			const findWithOps = createFindTool(dir, {
				operations: {
					exists: pathExists,
					glob: () => [
						join(dir, "normal.txt"),
						join(dir, ".env"),
						join(dir, "sub", "normal.txt"),
						...(linked ? [join(dir, "outside-link.txt")] : []),
					],
				},
			});
			const findOutput = resultText(await findWithOps.execute("find-1", { pattern: "**/*", path: dir }));
			expect(findOutput).toContain("normal.txt");
			expect(findOutput).toContain("sub/normal.txt");
			expect(findOutput).not.toContain(".env");
			expect(findOutput).not.toContain("outside-link");

			const ls = harness.session.agent.state.tools.find((tool) => tool.name === "ls");
			if (!ls) throw new Error("ls tool missing");
			const lsOutput = resultText(await ls.execute("ls-1", { path: "." }));
			expect(lsOutput).toContain(".hidden");
			expect(lsOutput).not.toContain(".env");
			expect(lsOutput).not.toContain("outside-link");
		} finally {
			harness.cleanup();
		}
	});
});
