import { mkdir as fsMkdir } from "fs/promises";
import { dirname } from "path";
import { type Static, Type } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { type WorkspaceBackupStore, writeFileInPlace } from "../workspace-backup.ts";
import { withFileMutationQueue } from "./file-mutation-queue.ts";
import { assertSafeFinalPath, resolveToCwd, toSafePathError } from "./path-utils.ts";
import { writeRenderers } from "./renderers/write.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { createToolError, isCodedToolError } from "./tool-errors.ts";

const writeSchema = Type.Object({
	path: Type.String({ description: "Path to the file to write (relative or absolute)" }),
	content: Type.String({ description: "Content to write to the file" }),
});

export const writeToolSystemPromptContribution = {
	snippet: "Create or overwrite files",
	guidelines: ["Use write only for new files or complete rewrites."],
} as const;

export type WriteToolInput = Static<typeof writeSchema>;

/**
 * Pluggable operations for the write tool.
 * Override these to delegate file writing to remote systems (for example SSH).
 *
 * Custom operations are responsible for their own symlink safety. The default local operations use
 * writeFileInPlace(noFollow).
 */
export interface WriteOperations {
	/** Write content to a file */
	writeFile: (absolutePath: string, content: string) => Promise<void>;
	/** Create directory recursively */
	mkdir: (dir: string) => Promise<void>;
}

const defaultWriteOperations: WriteOperations = {
	writeFile: (path, content) => writeFileInPlace(path, content, {}, { noFollow: true }),
	mkdir: (dir) => fsMkdir(dir, { recursive: true }).then(() => {}),
};

export interface WriteToolOptions {
	/** Custom operations for file writing. Default: local filesystem */
	operations?: WriteOperations;
	/** Per-session backup store snapshotting the previous content before each local write. */
	backupStore?: WorkspaceBackupStore;
}

export function createWriteToolDefinition(
	cwd: string,
	options?: WriteToolOptions,
): ToolDefinition<typeof writeSchema, undefined> {
	const ops = options?.operations ?? defaultWriteOperations;
	const backupStore = options?.backupStore;
	return {
		name: "write",
		label: "write",
		description:
			"Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
		promptSnippet: writeToolSystemPromptContribution.snippet,
		promptGuidelines: [...writeToolSystemPromptContribution.guidelines],
		parameters: writeSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		approval: "write",
		target: "path",
		formatApprovalDetails: ({ path }) => path,
		approvalCacheTargets: ({ path }) => [{ kind: "path", path, scope: "file" }],
		async execute(
			_toolCallId,
			{ path, content }: { path: string; content: string },
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		) {
			const absolutePath = resolveToCwd(path, ctx?.cwd || cwd);
			const dir = dirname(absolutePath);
			return withFileMutationQueue(absolutePath, async () => {
				// Do not reject from an abort event listener here: that would release the
				// mutation queue while an in-flight filesystem operation may still finish.
				// Checking signal.aborted after each await observes the same aborts while
				// keeping the queue locked until the current operation has settled.
				const throwIfAborted = (): void => {
					if (signal?.aborted) throw createToolError("tool_cancelled", "Operation aborted");
				};

				throwIfAborted();
				// A canonical path from the approval gate must not become a symlink before writing.
				assertSafeFinalPath(absolutePath, "write", "builtin:write");
				// Create parent directories if needed.
				await ops.mkdir(dir);
				throwIfAborted();

				// Back up the previous content before an in-place overwrite. A backup failure aborts
				// the write so the file is never overwritten without a recoverable prior copy.
				if (backupStore) {
					try {
						backupStore.snapshotFromDisk(absolutePath);
					} catch (error) {
						const safe = toSafePathError(error, "write", "builtin:write");
						if (isCodedToolError(safe)) throw safe;
						throw new Error(
							`Could not back up ${path} before writing: ${error instanceof Error ? error.message : String(error)}`,
						);
					}
				}

				// Write the file contents. The local in-place writer rejects a final symlink; custom
				// operations still get the final-path check above.
				try {
					await ops.writeFile(absolutePath, content);
				} catch (error) {
					throw toSafePathError(error, "write", "builtin:write");
				}
				// Only a successful write marks the turn's backup complete. The call swallows its own
				// journal failure, so it never turns a successful write into a tool error.
				backupStore?.markComplete(absolutePath);
				throwIfAborted();

				return {
					content: [{ type: "text", text: `Successfully wrote to ${path}` }],
					details: undefined,
				};
			});
		},
		...writeRenderers,
	};
}

export function createWriteTool(cwd: string, options?: WriteToolOptions): TypeBoxAgentTool<typeof writeSchema> {
	return wrapToolDefinition(createWriteToolDefinition(cwd, options));
}
