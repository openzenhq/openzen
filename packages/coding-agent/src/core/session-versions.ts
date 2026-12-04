import type { SessionEntry } from "./session-manager.ts";

/** Current session file format version written by this build. */
export const CURRENT_SESSION_VERSION = 3;

/**
 * First session version that may contain each entry type. Every type inherited
 * from the pi v1.7.0 fork base exists at version 3; no earlier version is
 * claimed for them.
 *
 * Per-customType data versions are not entry tags: they live in
 * `feature-session-entries-registry.ts` and are validated by the feature
 * session-entry baseline, not by this file-version map. The file format stays 3.
 */
export const SESSION_ENTRY_INTRODUCED_IN = {
	message: 3,
	thinking_level_change: 3,
	model_change: 3,
	usage: 3,
	compaction: 3,
	branch_summary: 3,
	custom: 3,
	custom_message: 3,
	context_edit: 3,
	label: 3,
	session_info: 3,
} as const satisfies Record<SessionEntry["type"], number>;
