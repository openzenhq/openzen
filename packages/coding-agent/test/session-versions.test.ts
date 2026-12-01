import { describe, expect, it } from "vitest";
import { CURRENT_SESSION_VERSION, SESSION_ENTRY_INTRODUCED_IN } from "../src/core/session-versions.ts";

describe("session entry versions", () => {
	it("records a version for every session entry type", () => {
		const versions = Object.values(SESSION_ENTRY_INTRODUCED_IN);
		expect(versions.length).toBeGreaterThan(0);
		for (const version of versions) {
			expect(Number.isInteger(version)).toBe(true);
			expect(version).toBeGreaterThanOrEqual(1);
			expect(version).toBeLessThanOrEqual(CURRENT_SESSION_VERSION);
		}
	});

	it("covers the current session entry union exactly", () => {
		expect(Object.keys(SESSION_ENTRY_INTRODUCED_IN).sort()).toEqual([
			"branch_summary",
			"compaction",
			"context_edit",
			"custom",
			"custom_message",
			"label",
			"message",
			"model_change",
			"session_info",
			"thinking_level_change",
			"usage",
		]);
	});
});
