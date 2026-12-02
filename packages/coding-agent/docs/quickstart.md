# Quickstart

OpenZen runs in your terminal and works with files on your machine. To use it, you need access to a model through a supported provider. This can be a subscription, an API key, or a local model.

For native Windows setup, read [Windows Setup](windows.md). For Android, read [Termux Setup](termux.md).

## 1. Install OpenZen

Install OpenZen from npm. This requires Node.js 22.19 or newer:

```bash
npm install -g --ignore-scripts openzen
```

OpenZen does not require dependency lifecycle scripts for a normal npm installation.

Verify the installation:

```bash
openzen --version
```

## 2. Start OpenZen

Change to the folder you want OpenZen to work with, then start it:

```bash
cd /path/to/folder
openzen
```

The working folder helps OpenZen discover relevant files, instructions, and configuration. OpenZen also uses it to group saved sessions.

<p align="center"><img src="images/interactive-mode.png" alt="OpenZen running in a terminal with a conversation, input editor, and status footer" width="750"></p>

The interface shows your conversation, an editor for prompts and commands, and a footer with the current folder, model, and session status. See [Use OpenZen in the terminal](usage.md) to learn how to add files, run commands, direct ongoing work, and manage results.

## 3. Choose a model

A **model** generates OpenZen's responses. A **provider** is the service or account OpenZen uses to access that model.

In OpenZen, run:

```text
/login
```

Choose a provider, then follow the prompts to use a subscription or store an API key. Run `/model` afterward if you want to select a different available model.

See [Choose a model and provider](models.md) for supported providers, environment-variable authentication, local models, and custom endpoints.

## 4. Give OpenZen a task

OpenZen shows each file read, search, command, and edit it performs. By default, it allows reads inside the working folder without a prompt, and asks before file writes, command execution, and reads outside the folder or of sensitive paths.

To change the policy, run `/approval` in the terminal. It shows the effective mode and where it came from. Use `--approval-mode <mode>` to set the mode for one process without saving it. The `yolo` mode runs writes and commands without approval prompts; use it only in a workspace you trust. See [Approve tool calls](security.md#approve-tool-calls).

Enter a task that matches your work, for example:

```text
Summarize @meeting-notes.md and save the action items to action-items.md.
```

```text
Explain how this repository is structured and how to run its checks.
```

```text
Compare @previous.csv with @current.csv and summarize the important changes.
```

Type `@` in the editor to search for a file instead of entering its full path. When OpenZen finishes, review its response and any changed files. Use version control or backups for important work. For untrusted or unattended work, use a container or another sandbox. See [Security](security.md).

## Continue later

OpenZen saves sessions automatically. Exit OpenZen, then resume the most recent session for the same working folder with:

```bash
openzen --continue
```

Use `/resume` to choose another saved session. See [Continue or branch a session](sessions.md) for session naming, branching, compaction, export, and sharing.

## Next steps

- [Use OpenZen interactively](usage.md) to learn input, commands, shortcuts, and queued messages.
- [Add instructions](configuration.md#context-files) that OpenZen should follow whenever it works in a folder.
- [Choose a model and provider](models.md).

### Choose how to customize OpenZen

Start with the least powerful mechanism that meets your need:

| Need | Start with |
|---|---|
| Give OpenZen persistent instructions for a folder | [`AGENTS.md`](configuration.md#context-files) |
| Reuse a prompt from the `/` menu | [Prompt template](prompt-templates.md) |
| Add task-specific instructions and supporting files | [Skill](skills.md) |
| Add executable tools, commands, or event handlers | [Extension](extensions.md) |
| Build a custom terminal component | [Terminal UI](tui.md) |
| Connect an unsupported model service | [Custom provider](custom-provider.md) |
| Install or distribute several resources | [OpenZen package](packages.md) |

## Uninstall OpenZen

If you installed OpenZen with npm, run:

```bash
npm uninstall -g openzen
```

If you used the installer, run it again and choose **Uninstall OpenZen**:

```bash
curl -fsSL https://openzen.dev/install.sh | sh
```

None of these methods removes configuration, credentials, sessions, or installed OpenZen packages from `~/.openzen/agent/`.
