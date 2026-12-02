# Doctor

`openzen doctor` checks the local installation and configuration without network access. It is read-only: it never migrates, quarantines or rewrites a file, and it never prints credential values.

```bash
openzen doctor
openzen doctor --json
```

## Checks

- Node.js version against the package engine requirement.
- Git Bash and PowerShell (Windows), or `bash` elsewhere.
- `PATH` presence and empty entries.
- Write access to the agent directory.
- Config directory existence and type.
- Credential file presence and provider count, never the values.
- Terminal type and whether stdout is a TTY.
- Detected install method.
- Last crash metadata (timestamp, kind, version), never the message or stack.
- Settings validation for global and project files: unknown keys, pruned invalid leaves, read-only newer files and parse errors.
- Effective approval mode and its source (`default`, `global`, `project`, or `CLI`). `--approval-mode` can be supplied to report a process override.
- Quarantined settings files and their recovery path.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Every check is `ok`, or only `warning` results were reported. |
| `1` | At least one check is an `error`, such as an unparseable settings file or an unwritable config directory. |
| `2` | An invalid doctor option was supplied. |

## JSON output

`--json` prints one report object:

```json
{
  "version": 1,
  "app": "openzen",
  "appVersion": "0.0.1",
  "checks": [
    { "id": "node", "status": "ok", "message": "Node 22.19.0 satisfies >=22.19.0." }
  ]
}
```

Each check has `id`, `status` (`ok`, `warning` or `error`), `message`, and optional `details`. Protected values are not included.

Doctor runs before the normal settings bootstrap, so a damaged settings file is reported in place and is never quarantined by the diagnostic run. For settings versioning and recovery rules, see [Settings](settings.md#file-versions-and-validation).
