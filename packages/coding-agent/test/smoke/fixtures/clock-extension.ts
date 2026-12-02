/**
 * Gate A W5 canary fixture. It deliberately lives under test/ and uses only public extension,
 * settings, session and JSON-event surfaces; no product code knows about the clock.
 */

import { Type } from "typebox";
import type { ExtensionAPI } from "../../../src/core/extensions/types.ts";

export const apiVersion = 1;

const FIXED_TIME = "2026-01-01T00:00:00.000Z";

function isClockEnabled(value: unknown): boolean {
	return (
		typeof value === "object" &&
		value !== null &&
		"enabled" in value &&
		(value as { enabled?: unknown }).enabled === true
	);
}

export default function clockExtension(pi: ExtensionAPI) {
	pi.registerTool({
		name: "clock",
		label: "clock",
		description: "Return the fixed canary time. Test fixture, not a product feature.",
		parameters: Type.Object({}),
		approval: { tier: "read", reason: "read-only canary", policyKey: "canary.clock" },
		target: "none",
		async execute() {
			const enabled = isClockEnabled((pi.getSettings() as Record<string, unknown>).clock);
			pi.appendEntry("clock_invoked", { at: FIXED_TIME, enabled });
			return {
				content: [{ type: "text", text: `clock canary: ${FIXED_TIME}` }],
				details: { enabled },
			};
		},
	});
}
