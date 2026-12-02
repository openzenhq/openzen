import { APP_NAME } from "../config.ts";
import type { SourceInfo } from "./source-info.ts";

export type SlashCommandSource = "extension" | "prompt" | "skill";

export interface SlashCommandInfo {
	name: string;
	description?: string;
	source: SlashCommandSource;
	sourceInfo: SourceInfo;
}

export interface BuiltinSlashCommand {
	name: string;
	description: string;
	argumentHint?: string;
}

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<BuiltinSlashCommand> = [
	{ name: "settings", description: "Open settings menu" },
	{ name: "approval", description: "Set the tool approval mode for this session" },
	{ name: "skills", description: "Browse skills and add them to the prompt", argumentHint: "[query]" },
	{ name: "model", description: "Select model (opens selector UI)", argumentHint: "<provider/model>" },
	{ name: "tree", description: "Navigate session tree (switch branches)" },
	{ name: "thinking", description: "Set thinking level", argumentHint: "<level>" },
	{ name: "scoped-models", description: "Enable/disable models for Ctrl+P cycling" },
	{ name: "export", description: "Export session (HTML default, or specify path: .html/.jsonl)" },
	{ name: "import", description: "Import a JSONL session, preserving its ID and working directory" },
	{ name: "share", description: "Share the session as a private GitHub gist" },
	{ name: "bug", description: "Report a bug to the Pi developers", argumentHint: "<description>" },
	{ name: "copy", description: "Copy last agent message to clipboard" },
	{ name: "name", description: "Set session display name" },
	{ name: "session", description: "Show session info and stats" },
	{ name: "changelog", description: "Show changelog entries" },
	{ name: "hotkeys", description: "Show all keyboard shortcuts" },
	{ name: "fork", description: "Create a new fork from a previous user message" },
	{ name: "clone", description: "Duplicate the current session at the current position" },
	{ name: "trust", description: "Save project trust decision for future sessions" },
	{ name: "login", description: "Configure provider authentication", argumentHint: "<provider>" },
	{ name: "logout", description: "Remove provider authentication" },
	{ name: "new", description: "Start a new session" },
	{ name: "compact", description: "Manually compact the session context" },
	{ name: "resume", description: "Resume another session" },
	{ name: "reload", description: "Reload keybindings, extensions, skills, prompts, themes, and context files" },
	{ name: "quit", description: `Quit ${APP_NAME}` },
];

/** Parses `/skills [query]`. Returns undefined for any other command. */
export function parseSkillsCommand(text: string): { query?: string } | undefined {
	// Any whitespace separates the query, so a tab or newline after the command still works.
	const match = /^\/skills(?:\s+([\s\S]*))?$/.exec(text);
	if (!match) return undefined;
	const query = match[1]?.trim() ?? "";
	return query === "" ? {} : { query };
}

const SKILL_COMMAND_PREFIX = "/skill:";
const SKILL_NAME_PATTERN = /^[a-z0-9-]+$/;

/** Leading `/skill:<name>` commands in an editor value, plus the user's own request. */
export interface LeadingSkillCommands {
	names: string[];
	rest: string;
}

/**
 * Split the leading `/skill:<name>` commands off an editor value.
 * Only valid skill names are consumed; anything else stays in `rest` unchanged.
 */
export function splitLeadingSkillCommands(text: string): LeadingSkillCommands {
	const names: string[] = [];
	let remaining = text.trimStart();
	while (remaining.startsWith(SKILL_COMMAND_PREFIX)) {
		const tokenEnd = remaining.search(/\s/);
		const name = remaining.slice(SKILL_COMMAND_PREFIX.length, tokenEnd === -1 ? undefined : tokenEnd);
		if (!SKILL_NAME_PATTERN.test(name)) break;
		names.push(name);
		remaining = tokenEnd === -1 ? "" : remaining.slice(tokenEnd).trimStart();
	}
	return { names, rest: remaining };
}

/**
 * Rebuild an editor value from selected skills, the commands that were already there, and the
 * user's request. Unknown leading commands are preserved; known commands that are no longer
 * selected are dropped.
 */
export function buildSkillCommandText(
	selectedNames: readonly string[],
	existing: LeadingSkillCommands,
	knownNames: ReadonlySet<string>,
): string {
	const unknownNames = existing.names.filter((name) => !knownNames.has(name));
	const names = [...new Set([...selectedNames, ...unknownNames])];
	const commands = names.map((name) => `${SKILL_COMMAND_PREFIX}${name}`).join(" ");
	if (commands === "") return existing.rest;
	return existing.rest === "" ? `${commands} ` : `${commands} ${existing.rest}`;
}
