# Changelog

All notable changes to `openzen`. This project is derived from Pi v1.7.0; see [UPSTREAM.md](../../UPSTREAM.md) for
the base commit and how upstream changes are taken.

## [Unreleased]

### Breaking Changes

- Removed the bundled documentation tree and the `getDocsPath` export. The npm package, standalone binaries, and the
  system prompt now ship only the README and examples; guides live at `SITE_URL`.
- `SkillInvocationMessageComponent` now accepts an array of parsed skill blocks instead of one block, so a message
  with several `/skill:` commands renders all of them. Pass `[block]` for the old single-block shape.

### Added

- `/skills` opens a grouped, searchable skill picker with a preview pane; `/skills <query>` pre-filters it. `Tab`
  checks several skills and `Enter` inserts them into the editor as `/skill:<name> ` commands without sending, and
  consecutive skill commands in one message are expanded in order.
- `Alt+S` (`app.skills.open`) opens the skills picker from the editor. Existing leading `/skill:` commands are
  pre-checked, and inserting merges the selection with the rest of the prompt instead of replacing it.
- Added design tokens for new presentation code: semantic color roles mapped to existing theme tokens, spacing and
  density, ASCII/Unicode symbol presets, and full/reduced/none motion. Existing components are not migrated yet.
- Added a plain-text frame baseline harness for the current shell at 80x24 and 120x40, regular and fullscreen, in
  color and no-color modes.
- Extension features can declare namespaced settings with `defineFeatureSettings`: schema, defaults, and a
  contiguous migration chain. `ctx.session.append()` and `ctx.session.entries()` write and read versioned custom
  entries defined with `defineFeatureSessionEntry`; `pi.appendEntry()` remains the untyped escape hatch.
- Feature tools can declare structured approval targets for network, session, UI, and subagent resources. A
  `FeatureTrust` decides which first-party features keep their declared tier; grants and audit cover the new kinds.
- Extension UI forms: `ctx.ui.form()` accepts serializable text, number, select, and confirm fields and returns
  submitted, cancelled, or unavailable. RPC clients opt in with `set_ui_support { forms: true }`.
- The feature test harness (`createFeatureHarness`) runs a fixture feature through the real builtin path, approval
  gate, job registry, session facade, settings, and forms without a real provider.
- Feature settings now record a per-namespace schema version (`featureSettingsVersions`), so each feature can migrate
  its own settings independently of the settings-file version.
- `npm run check:aliases` rejects `@earendil-works/*` and `@mariozechner/*` imports in package source outside the
  extension module registry. The registry in `core/extensions/extension-modules.ts` is now the single source for the
  loader, virtual module, resource loader, and source runtime alias maps.

### Changed

- Footer rendering now uses the status bar segment model. Default output is unchanged;
  `OPENZEN_UI_STATUSBAR=legacy` restores the previous layout for one minor. Extension widgets now
  render through a widget host with the same placements, ordering, 10-line cap and disposal
  behavior.
- `NO_COLOR` (non-empty) and `TERM=dumb` now disable color SGR emitted through the normal theme/color path without
  changing text or attributes; `OPENZEN_ASCII=1` selects ASCII symbols for code that uses the new design tokens.
  Content-driven colors, such as Mermaid `classDef` fills, and raw SGR outside that path are not stripped. Default
  color output outside those environment states is unchanged. Full-product ASCII rendering is not enabled yet.
- `/model` and `/thinking` selections persist by default: Enter (and `/model <model>`, `/thinking <level>`) saves the
  model or thinking level as the default for new sessions, while `Ctrl+S` selects for the current session only.
  The old `app.thinking.save` keybinding id is migrated to `app.thinking.temporary`.
- Skill commands no longer appear in the `/` autocomplete by default. Set `enableSkillCommands` to `true` to restore
  the flat list; the `/skills` picker and manually entered `/skill:<name>` commands work regardless.
- A skill invocation renders as a header line inside the prompt block instead of a separate message with its own
  background. Several skills share one header line (`[skill] a, b`) and expand to each body in order.
- The settings file is now schema version 3. Existing version 2 files migrate automatically with a `.bak`. A file
  with a feature namespace written by a newer build is read-only in that scope: the loader warns, reads defaults,
  and refuses writes instead of merging or overwriting the newer data.
- `ctx.session.append()` and `ctx.session.entries()` require the definition to be registered with the same custom
  type, schema, and version. A stale definition fails instead of reading newer data.
- `ctx.jobs.executeTool()` requires an active turn and returns `no_active_turn` from a detached job callback.
- RPC form results that are valid JSON but invalid against the request now resolve `cancelled/invalid` instead of
  `unavailable/host_unsupported`. Disabled select options are display-only and cannot be submitted.
- The job registry counts only settled handles toward its 256-entry retention cap. Running and queued jobs are never
  evicted, so starting many jobs cannot drop a completed result.
- Session and UI tools must derive their approval target from a hook; the feature harness rejects a manifest that
  declares them without `targetDerivation: "hook"`, an unregistered command, or a job kind owned by another feature.
- Internal package references in the README and `UPSTREAM.md` now use the `@openzenhq/pi-*` names. The upstream
  `@earendil-works/*` and `@mariozechner/*` names remain accepted only as extension import aliases at the loader
  boundary.
- Provider login guidance points at the shipped README, and codemode guidance points at `SITE_URL`; neither prints a
  local `docs/*.md` path anymore.

### Fixed

- Approval target comparison fails closed for an unknown target kind and compares Windows volume roots
  case-insensitively. A target change after a prompt can no longer compare equal by accident.
- A newer-build feature namespace is no longer merged field by field or overwritten by an older build; the scope is
  read-only and the file is left unchanged.
- `setFeatureSettings` snapshots the caller's value, so mutating the object after the call no longer changes stored
  state.
- `check:features` resolves the reference HEAD through `git rev-parse` with loose-ref and packed-ref fallbacks, so
  reference pins validate in linked worktrees and packed-ref clones.

## [0.0.1] - 2026-11-29

### Added

- `openzen`, a single npm package that bundles the agent, model, TUI, MCP, codemode, schema, and telemetry packages,
  so a global install resolves nothing from a workspace.
- The `openzen` command, the `~/.openzen` configuration directory, and the `OPENZEN_CODING_AGENT_DIR` environment
  variable.
- `openzen.dev` as the single origin for the feature URLs (version check, model catalog, session viewer, installer,
  changelog); each of them degrades when the host is unreachable.
- Upstream work after Pi v1.7.0, up to commit b9aae3596.

### Changed

- Renamed the product from Pi: application name, configuration directory, environment variables, `User-Agent`,
  provider attribution, and the internal module scope (`@openzenhq/*`).
- Committed the generated model data, so `npm run build:offline` and CI builds are reproducible without fetching
  provider catalogs.

### Removed

- The Radius provider and everything it carried: OAuth login, the `radius.pi.dev` model gateway, `/share` uploads,
  `/bug` report uploads, the catalog source, and its model data. `/share` creates a private GitHub gist and `/bug`
  writes a zip archive locally; neither contacts a server.
- The upstream preview-package, model-catalog, binary, Nix, and issue-governance workflows.

### Fixed

- Startup release notes no longer print the inherited changelog: entries are bounded by the running version, so a
  build below the inherited history shows nothing.
- After login, a provider whose catalog lacks the configured default model selects the first model it returned
  instead of reporting an error.
