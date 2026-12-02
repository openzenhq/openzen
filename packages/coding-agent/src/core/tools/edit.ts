import { constants } from "fs";
import { access as fsAccess } from "fs/promises";
import { type Static, Type } from "typebox";
import { splitBom } from "../../utils/text.ts";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { isStale, statSignature, type WorkspaceBackupStore, writeFileInPlace } from "../workspace-backup.ts";
import {
	applyEditsToNormalizedContent,
	applyReplacementsToOriginal,
	type Edit,
	generateEditDiff,
	normalizeToLF,
} from "./edit-diff.ts";
import { withFileMutationQueue } from "./file-mutation-queue.ts";
import { assertSafeFinalPath, readFileNoFollow, resolveToCwd, toSafePathError } from "./path-utils.ts";
import { type EditRenderState, editRenderers } from "./renderers/edit.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { createToolError } from "./tool-errors.ts";

const replaceEditSchema = Type.Object(
	{
		oldText: Type.String({
			description:
				"Exact text for one targeted replacement. It must be unique in the original file and must not overlap with any other edits[].oldText in the same call.",
		}),
		newText: Type.String({ description: "Replacement text for this targeted edit." }),
	},
	{},
);

const editSchema = Type.Object(
	{
		path: Type.String({ description: "Path to the file to edit (relative or absolute)" }),
		edits: Type.Array(replaceEditSchema, {
			description:
				"One or more targeted replacements. Each edit is matched against the original file, not incrementally. Do not include overlapping or nested edits. If two changes touch the same block or nearby lines, merge them into one edit instead.",
		}),
	},
	{},
);

export const editToolSystemPromptContribution = {
	snippet: "Make precise file edits with exact text replacement, including multiple disjoint edits in one call",
	guidelines: [
		"Use edit for targeted changes. Batch changes to one file in a single call.",
		"Each edits[].oldText must exactly and uniquely match the original file. Keep matches short and non-overlapping; merge nearby changes without including large unchanged regions.",
	],
} as const;

export type EditToolInput = Static<typeof editSchema>;
type LegacyEditToolInput = EditToolInput & {
	oldText?: unknown;
	newText?: unknown;
};

type SingleEditInput = { oldText: string; newText: string };

function isSingleEditInput(value: unknown): value is SingleEditInput {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return false;
	}

	const edit = value as Record<string, unknown>;
	return typeof edit.oldText === "string" && typeof edit.newText === "string";
}

export interface EditToolDetails {
	/** Display-oriented diff of the changes made */
	diff: string;
	/** Standard unified patch of the changes made */
	patch: string;
	/** Line number of the first change in the new file (for editor navigation) */
	firstChangedLine?: number;
}

/**
 * Pluggable operations for the edit tool.
 * Override these to delegate file editing to remote systems (for example SSH).
 *
 * Custom operations are responsible for their own symlink safety. The default local operations use
 * readFileNoFollow and writeFileInPlace(noFollow).
 */
export interface EditOperations {
	/** Read file contents as a Buffer */
	readFile: (absolutePath: string) => Promise<Buffer>;
	/** Write content to a file */
	writeFile: (absolutePath: string, content: string) => Promise<void>;
	/** Check if file is readable and writable (throw if not) */
	access: (absolutePath: string) => Promise<void>;
}

const defaultEditOperations: EditOperations = {
	readFile: (path) => readFileNoFollow(path, "edit"),
	writeFile: (path, content) => writeFileInPlace(path, content, {}, { noFollow: true }),
	access: (path) => fsAccess(path, constants.R_OK | constants.W_OK),
};

export interface EditToolOptions {
	/** Custom operations for file editing. Default: local filesystem */
	operations?: EditOperations;
	/** Per-session backup store snapshotting the pre-edit content before each local write. */
	backupStore?: WorkspaceBackupStore;
}

function prepareEditArguments(input: unknown): EditToolInput {
	if (!input || typeof input !== "object") {
		return input as EditToolInput;
	}

	const args = input as Record<string, unknown>;

	// Some models (Opus 4.6, GLM-5.1) send edits as a JSON string instead of an array.
	// Others send a single edit object instead of a one-element edits array.
	if (typeof args.edits === "string") {
		try {
			const parsed = JSON.parse(args.edits);
			if (Array.isArray(parsed)) {
				args.edits = parsed;
			} else if (isSingleEditInput(parsed)) {
				args.edits = [parsed];
			}
		} catch {}
	} else if (isSingleEditInput(args.edits)) {
		args.edits = [args.edits];
	}

	const legacy = args as LegacyEditToolInput;
	if (typeof legacy.oldText !== "string" || typeof legacy.newText !== "string") {
		return args as EditToolInput;
	}

	const edits = Array.isArray(legacy.edits) ? [...legacy.edits] : [];
	edits.push({ oldText: legacy.oldText, newText: legacy.newText });
	const { oldText: _oldText, newText: _newText, ...rest } = legacy;
	return { ...rest, edits } as EditToolInput;
}

function validateEditInput(input: EditToolInput): { path: string; edits: Edit[] } {
	if (!Array.isArray(input.edits) || input.edits.length === 0) {
		throw new Error("Edit tool input is invalid. edits must contain at least one replacement.");
	}
	return { path: input.path, edits: input.edits };
}

export function createEditToolDefinition(
	cwd: string,
	options?: EditToolOptions,
): ToolDefinition<typeof editSchema, EditToolDetails | undefined, EditRenderState> {
	const ops = options?.operations ?? defaultEditOperations;
	const backupStore = options?.backupStore;
	return {
		name: "edit",
		label: "edit",
		description:
			"Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit instead of emitting overlapping edits. Do not include large unchanged regions just to connect distant changes.",
		promptSnippet: editToolSystemPromptContribution.snippet,
		promptGuidelines: [...editToolSystemPromptContribution.guidelines],
		parameters: editSchema,
		constrainedSampling: { type: "json_schema", strict: "prefer" },
		approval: "write",
		target: "path",
		formatApprovalDetails: ({ path }) => path,
		approvalCacheTargets: ({ path }) => [{ kind: "path", path, scope: "file" }],
		renderShell: "self",
		prepareArguments: prepareEditArguments,
		async execute(_toolCallId, input: EditToolInput, signal?: AbortSignal, _onUpdate?, ctx?: ExtensionContext) {
			const { path, edits } = validateEditInput(input);
			const absolutePath = resolveToCwd(path, ctx?.cwd || cwd);

			return withFileMutationQueue(absolutePath, async () => {
				// Do not reject from an abort event listener here: that would release the
				// mutation queue while an in-flight filesystem operation may still finish.
				// Checking signal.aborted after each await observes the same aborts while
				// keeping the queue locked until the current operation has settled.
				const throwIfAborted = (): void => {
					if (signal?.aborted) throw createToolError("tool_cancelled", "Operation aborted");
				};

				throwIfAborted();

				// A canonical path from the approval gate must not become a symlink before editing.
				assertSafeFinalPath(absolutePath, "edit", "builtin:edit");

				// Check if file exists.
				try {
					await ops.access(absolutePath);
				} catch (error: unknown) {
					throwIfAborted();
					const errorMessage =
						error instanceof Error && "code" in error ? `Error code: ${error.code}` : String(error);
					throw new Error(`Could not edit file: ${path}. ${errorMessage}.`);
				}
				throwIfAborted();

				// Capture the read-time signature before reading, so an external change during the
				// read window or before the write is caught by the stale check.
				const readTimeSignature = statSignature(absolutePath);

				// Read the file without following a final-component symlink. The diff is model-visible,
				// so a read that follows a swapped link would leak outside content even though the
				// later write is rejected.
				let buffer: Buffer;
				try {
					buffer = await ops.readFile(absolutePath);
				} catch (error) {
					throw toSafePathError(error, "edit", "builtin:edit");
				}
				const rawContent = buffer.toString("utf-8");
				throwIfAborted();

				// Strip BOM before matching. The model will not include an invisible BOM in oldText.
				const { bom, text: content } = splitBom(rawContent);
				const normalizedContent = normalizeToLF(content);
				const { baseContent, newContent, replacements } = applyEditsToNormalizedContent(
					normalizedContent,
					edits,
					path,
				);
				// Diff before writing, so diff computation cannot fail after the write.
				const editDiff = generateEditDiff(path, baseContent, newContent, replacements);
				throwIfAborted();

				// Splice into the original text, so untouched lines keep their line endings. Without any CR
				// the original is the normalized text, and the normalized result is already final.
				const finalContent =
					bom + (content === normalizedContent ? newContent : applyReplacementsToOriginal(content, replacements));

				// Reject when the file changed since it was read, so an external edit is not overwritten.
				if (isStale(readTimeSignature, statSignature(absolutePath))) {
					throw createToolError(
						"stale_file",
						`File ${path} was modified since it was read; aborting the edit to avoid overwriting external changes.`,
					);
				}

				// Back up the pre-edit content before an in-place overwrite. A backup failure aborts
				// the edit so the file is never overwritten without a recoverable prior copy.
				if (backupStore) {
					try {
						backupStore.snapshot(absolutePath, buffer);
					} catch (error) {
						throw new Error(
							`Could not back up ${path} before editing: ${error instanceof Error ? error.message : String(error)}`,
						);
					}
				}

				try {
					await ops.writeFile(absolutePath, finalContent);
				} catch (error) {
					throw toSafePathError(error, "edit", "builtin:edit");
				}
				// Only a successful write marks the turn's backup complete. The call swallows its own
				// journal failure, so it never turns a successful edit into a tool error.
				backupStore?.markComplete(absolutePath);
				throwIfAborted();

				return {
					content: [
						{
							type: "text",
							text: `Successfully replaced ${edits.length} block(s) in ${path}.`,
						},
					],
					details: editDiff,
				};
			});
		},
		...editRenderers,
	};
}

export function createEditTool(cwd: string, options?: EditToolOptions): TypeBoxAgentTool<typeof editSchema> {
	return wrapToolDefinition(createEditToolDefinition(cwd, options));
}
