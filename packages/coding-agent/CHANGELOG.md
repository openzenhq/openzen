# Changelog

All notable changes to `openzen`. This project is derived from Pi v1.7.0; see [UPSTREAM.md](../../UPSTREAM.md) for
the base commit and how upstream changes are taken.

## [Unreleased]

### Changed

- `/model` and `/thinking` selections persist by default: Enter (and `/model <model>`, `/thinking <level>`) saves the
  model or thinking level as the default for new sessions, while `Ctrl+S` selects for the current session only.
  The old `app.thinking.save` keybinding id is migrated to `app.thinking.temporary`.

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
