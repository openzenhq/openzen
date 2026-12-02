# Configuration

OpenZen supports user-level and project configuration. User-level configuration lives in the agent directory, which defaults to `~/.openzen/agent`. Project configuration lives in `.openzen` under the working directory and loads after [project trust](security.md#understand-project-trust) is granted. The only exception is `sessionDir`, which OpenZen reads before resolving trust so it can locate sessions.

In interactive mode, use `/settings` to change common preferences. The settings menu shows the effective approval mode and its source read-only; run `/approval` to change it. For other options, ask OpenZen to update the configuration or edit the relevant files directly. Run `/reload` after manually changing settings, keybindings, instructions, or resources.

`/approval` writes the selected mode to the global settings file and waits for the write. A trusted project settings file can still override it, and `--approval-mode <mode>` overrides both for one process without writing a file. The selector reports which source is effective. If the global file is read-only or a concurrent write wins, `/approval` reports the change as a `session` mode that applies only to this process and remains unsaved instead of claiming success. See [Approve tool calls](security.md#approve-tool-calls) for the mode table and the `yolo` risk.

## Agent directory

The agent directory is shown as `<agent-dir>` below. It defaults to `~/.openzen/agent`. Set its location with the `OPENZEN_CODING_AGENT_DIR` environment variable, the `--agent-dir` command-line option, or the SDK's [`agentDir`](sdk.md) option.

The agent directory sits under the base config directory, which defaults to `~/.openzen`. Set the base directory with the `OPENZEN_CONFIG_DIR` environment variable.

| Path | Responsibility |
|---|---|
| `<agent-dir>/settings.json` | User-level [settings](settings.md), including preferences, defaults, resource paths, and OpenZen package declarations. |
| `<agent-dir>/keybindings.json` | Custom terminal UI and application [keybindings](keybindings.md). |
| `<agent-dir>/mcp.json` | [MCP servers](mcp.md) available in every project. |
| `<agent-dir>/models.json` | [Compatible endpoints, models, and model overrides](models.md#configure-a-compatible-endpoint). |
| `<agent-dir>/auth.json` | Saved API keys and OAuth credentials. |
| `<agent-dir>/AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`, or `CLAUDE.MD` | User instructions applied across working directories. |
| `<agent-dir>/SYSTEM.md` | Replaces OpenZen's default system prompt. |
| `<agent-dir>/APPEND_SYSTEM.md` | Adds instructions to OpenZen's system prompt. |
| `<agent-dir>/extensions/` | User [extensions](extensions.md). |
| `<agent-dir>/skills/` | User [skills](skills.md) and supporting files. |
| `<agent-dir>/prompts/` | User [prompt templates](prompt-templates.md) exposed as slash commands. |
| `<agent-dir>/themes/` | User [theme](themes.md) files. |

## Migrating from pi

OpenZen does not import configuration from an existing pi installation and never reads a pi configuration directory at startup. It begins with an empty `~/.openzen`, and the first interactive start prints a one-time notice explaining that pi state was not imported. An explicit `openzen migrate-from-pi` command, which copies selected configuration without moving or editing the original, is planned for a later release.

## Project `.openzen` directory

| Path | Responsibility |
|---|---|
| `.openzen/settings.json` | Project-level [settings](settings.md), resource paths, and OpenZen package declarations. |
| `.openzen/mcp.json` | Project [MCP servers](mcp.md). |
| `.openzen/SYSTEM.md` | Replaces the system prompt for the project. |
| `.openzen/APPEND_SYSTEM.md` | Adds project-specific instructions to the system prompt. |
| `.openzen/extensions/` | Project extensions. |
| `.openzen/skills/` | Project skills and supporting files. |
| `.openzen/prompts/` | Project prompt templates exposed as slash commands. |
| `.openzen/themes/` | Project theme files. |

For `SYSTEM.md` and `APPEND_SYSTEM.md`, the trusted project file takes precedence over the corresponding agent-directory file. Files with the same name are not combined.

## Context files

Context files are separate from project `.openzen` configuration. OpenZen loads them from the agent directory, the working directory, and its parent directories. A context file applies whenever OpenZen runs in its directory or anywhere below it.

An `AGENTS.override.md` replaces `AGENTS.md` or `CLAUDE.md` only in the same directory. It does not suppress context files from the agent directory or other directories.

Context-file discovery does not require project trust.
