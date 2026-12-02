# Run OpenZen safely

Treat model-generated commands and code as untrusted. OpenZen can read, change, and execute files with the permissions of the account that started it. Every registered tool call passes through one approval gate: the default `always-ask` mode allows reads inside the workspace, asks before writes and commands, and asks before reads outside the workspace or of built-in sensitive paths. Extensions, package installers, language servers, and other child processes run with those same permissions unless an operating-system or virtualization boundary restricts them.

Files, comments, instructions, command output, and model responses can steer the model through prompt injection. Project trust controls which project resources load at startup, but it does not make that content or the resulting actions safe.

Safety comes from limiting the files, credentials, processes, and network services OpenZen can access and affect if a generated action is wrong or hostile. Watching the transcript, using project trust, and reviewing changes do not create a security boundary.

## Choose how to run OpenZen

Different ways of running OpenZen place different limits on what generated commands can access:

| How OpenZen runs | What remains protected |
|---|---|
| Directly, with the permissions of its operating-system user | Anything that user cannot access. A dedicated user account can narrow those permissions, but OpenZen still shares the operating system and network with other users. |
| Entirely inside a container, virtual machine, or sandbox | Host files and processes that you do not expose to the environment. Credentials and network services remain accessible if you make them available inside it. This is usually the strongest practical option. |
| Outside the isolated environment, with only its built-in tools running inside | Host resources are protected from actions performed through those tools. OpenZen itself and other extensions remain outside the boundary, so this is a narrower form of isolation. |

The working folder controls resource discovery and the default location for tools, but it does not prevent commands from accessing other paths available to the OpenZen process.

Whichever option you choose, only provide the files and services required for the task. Keep credentials outside the environment where possible, or use narrowly scoped, short-lived credentials. Restrict network access when commands do not need it.

For setup instructions and the limitations of each isolation method, see [Run OpenZen in an isolated environment](containerization.md).

<a id="project-trust"></a>

## Understand project trust

Project trust controls whether OpenZen loads most settings and resources supplied by a working folder. It prevents a folder from silently loading executable extensions before you approve it.

Project trust is not a complete startup boundary. OpenZen reads the project `sessionDir` setting while selecting or creating a session, before it resolves project trust. Declining trust prevents the remaining project settings and protected resources from loading, but it cannot undo that initial session-directory lookup.

Project trust does not limit what tool calls can access or affect. After OpenZen starts, enabled tools still use the operating-system permissions of the OpenZen process. Instructions and other content in the folder can also influence the model.

### Resources protected by project trust

OpenZen requires a project-trust decision when it finds any of these resources from the current working directory:

- `.openzen/settings.json`
- `.openzen/mcp.json`
- `.openzen/extensions`, `.openzen/skills`, `.openzen/prompts`, or `.openzen/themes`
- `.openzen/SYSTEM.md` or `.openzen/APPEND_SYSTEM.md`
- project `.agents/skills` in the current directory or an ancestor directory

A bare `.openzen` directory does not require project trust.

Granting project trust allows OpenZen to load:

- project settings
- project MCP servers from `.openzen/mcp.json`
- extensions, skills, prompt templates, themes, and system-prompt files under `.openzen`
- missing packages configured through project settings
- project-local and project-package extensions

Declining project trust skips those protected resources, except for the initial `sessionDir` lookup described above.

Context files such as `AGENTS.override.md`, `AGENTS.md`, and `CLAUDE.md` load regardless of project trust unless you disable context loading. Treat instructions in a folder as untrusted input even when you decline project trust.

### How OpenZen chooses a trust decision

A command-line `--approve` or `--no-approve` override applies first. When protected resources exist and there is no command-line override:

1. User-level and command-line extensions can handle the `project_trust` event. The first extension that returns yes or no owns the decision.
2. If no extension decides, OpenZen looks for a saved decision for the current directory or one of its parents. The closest decision applies.
3. If no saved decision applies, OpenZen follows the global `defaultProjectTrust` setting, whose default is `"ask"`.

Saved decisions use canonical directory paths and live in:

```text
~/.openzen/agent/trust.json
```

Use `/trust` to save a decision for future OpenZen processes.

### Project trust without an interactive prompt

Print, JSON, and RPC modes cannot show the built-in trust prompt. If no command-line override, extension, or saved decision applies:

- `defaultProjectTrust: "always"` loads protected project resources.
- `defaultProjectTrust: "ask"` or `"never"` skips them.

Use `--approve` or `--no-approve` when an automated run needs an explicit one-time decision.

## Approve tool calls

The approval gate wraps every tool in the session registry, including built-in tools, extension tools, MCP tools, SDK `baseToolsOverride` tools, and tools that an extension registers later. Codemode scripts and nested `ctx.executeTool()` calls use the same registry, so they cannot bypass it. The tier comes from the tool's source, not its name: built-in tools use the published tier, MCP tools are always `write`, and extension, SDK and unknown tools are `exec` no matter what they declare.

The default `approvalMode` is `always-ask`:

| Mode | In-workspace read | Outside or sensitive read | Write | Exec |
|---|---|---|---|---|
| `always-ask` (default) | allow | ask | ask | ask |
| `write` | allow | ask | allow | ask |
| `yolo` | allow | allow | allow | allow |

Headless print, JSON and RPC sessions have no approval prompt by default. Any call that would ask is denied with `permission_denied` instead. An RPC client must send `set_approval_support` before it can answer a prompt; `hasUI` alone is not enough. Prompt timeouts, missing UI, and prompt failures resolve to deny.

### Change the mode

In interactive mode, run `/approval` to see the effective mode and its source (`default`, `global`, `project`, `session`, or `CLI`) and choose a mode. The selector writes the choice to the global settings file and applies it immediately; no `/reload` is needed. `/settings` also shows the effective mode, read-only.

The effective mode comes from the highest-priority source:

1. `--approval-mode <always-ask|write|yolo>` for the current process. It is not saved and survives `/reload`, but not a new process.
2. A trusted project `.openzen/settings.json`.
3. Global `<agent-dir>/settings.json`.
4. The default, `always-ask`.

If project settings override the value you select, the command names the project file and the effective mode instead of claiming success. If `--approval-mode` is active, the command says that the current process is still controlled by the CLI override. Use `--approval-mode` for a one-process change, or edit the project file to change a project-wide policy after trust.

`/approval` reports `Saved` only after the global settings write reaches disk. If the global file is read-only, failed to load, or a concurrent writer changes `approvalMode` first, the selector warns before selection where possible and the command reports the unsaved result. A concurrent write keeps the on-disk value instead of overwriting it; the selected mode can remain effective for the current process as a `session` source, and the message states both the session and on-disk modes. A later successful save clears the session source. Retry after resolving the conflict or use `--approval-mode` when only this process should change.

`yolo` allows file writes and command execution without approval prompts. Selecting it in `/approval` requires a second confirmation because it removes the main interactive safety boundary. It does not bypass tool/user `deny` rules, setup failures, or headless limits. There is no `--auto-approve` option; `--auto-approve` is rejected and must not be used as a silent alias.

Built-in reads outside the session workspace are restricted, as are `.env*`, `.git-credentials`, `~/.ssh/**`, `~/.aws/**`, `~/.config/gh/**`, `~/.npmrc`, cloud credential paths and browser cookie stores. Path decisions resolve the deepest existing ancestor, follow symlinks, normalize Windows trailing dots/spaces and 8.3 aliases, and apply the volume's case behavior separately for the workspace and home volumes. A symlink that cannot be resolved is rejected rather than treated as a missing path. `grep`, `find` and `ls` filter each returned entry through the same boundary and respect `.gitignore` for searches.

After approval, trusted built-in path tools receive the canonical path the gate approved instead of the raw argument; `read` mirrors the tool's NFD/AM-PM/curly-quote variant resolution before deciding. The final path component is rechecked immediately before opening: `read` also uses `O_NOFOLLOW` on POSIX, and write/edit reject a symlink swapped in after authorization. A process that can replace an ancestor directory between that lstat and the in-place write remains outside this guarantee; extension-provided path tools are prompted on their declared target but are not rewritten to a canonical path. Setup failures stay sticky for the session, even if the settings file is later repaired.

`approve once` and `approve for session` are available in interactive and approval-capable RPC sessions. Session grants are capability-pinned: a write grant covers read but not the reverse, a folder grant covers direct children only, searches need a tree grant, and an exec grant matches one exact canonical argument set. A command such as `git status && rm -rf build` never inherits a grant for `git status`. `tools.approval` in settings can deny or prompt for a tool by name or policy key; a deny in any settings layer is absolute. Project settings are ignored until the project is trusted.

Approval decisions are written to an append-only audit log under the agent directory (`audit/<session>.jsonl`), one file per session. Records contain the session, tool call, mode, tier, decision source, policy key, target digest and argument hash; they never contain arguments, paths, commands or file contents. Deleting a session does not delete its audit records. If approval rules fail to load, the wrapper cannot install, or the audit sink cannot open, writes, commands and outside or sensitive reads are denied with `decision source=setup` and a diagnostic.

Gate A keeps grants in memory only. Persistent grants, `restrictedFolders`, search-result user-deny rules, and bash compound-command pattern analysis are Gate B.

## Reduce impact and improve recovery

These practices do not replace isolation, but they reduce exposure or make recovery easier:

- Give OpenZen access only to files and services required for the task.
- Use snapshots, backups, or version control before substantial changes.
- Review extensions and packages before loading them. Extensions execute inside the OpenZen process.
- Prefer narrowly scoped, short-lived credentials.
- Review diffs and generated output before applying results to another system.
- Review sessions before exporting or sharing them. They can contain prompts, tool arguments, command output, file contents, and credentials exposed during the conversation.

## Report a security issue

Follow the repository [Security Policy](https://github.com/openzenhq/openzen/blob/main/SECURITY.md). Do not open a public issue for a security-sensitive report.

Expected local-agent behavior, prompt injection from untrusted content, lack of a built-in sandbox, and behavior from user-installed extensions or skills are generally outside the security boundary unless the report demonstrates a privilege-boundary bypass or access that the local user did not already have.
