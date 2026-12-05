# Development Rules

## Conversational Style

- Keep answers short and concise
- No emojis in commits, issues, PR comments, or code
- No fluff or cheerful filler text (e.g., "Thanks @user" not "Thanks so much @user!")
- Technical prose only, be direct
- Use concise, clear, simple language. Define unavoidable jargon before using it.
- Explain non-trivial designs and problems as: problem, concrete example or short trace, then solution. State why the solution is necessary and distinguish it from optional complexity.
- Prefer concrete behavior and small illustrations over abstract summaries, dense terminology, or unexplained lists of changes.
- When the user asks a question, answer it first before making edits or running implementation commands.
- When responding to user feedback or an analysis, explicitly say whether you agree or disagree before saying what you changed.

## Code Quality

- Read files in full before wide-ranging changes, before editing files you have not fully inspected, and when asked to investigate or audit. Do not rely on search snippets for broad changes.
- Before recommending a fix design, check how sibling implementations (other adapters, providers, commands) handle the same concern, and follow that pattern. If you deviate, say why.
- No `any` unless absolutely necessary.
- Never tell the members of a typed union apart with `in` (`"report" in entry`): make it a tagged union (a `kind` field) and switch on the tag. `in` is only for values of unknown type at a trust boundary (wire input, files, Node errors), for feature detection, and for stored or frozen wire formats that a version bump would have to change (say so in a comment).
- No runtime checks of values whose types TypeScript already guarantees (no `typeof`/`instanceof`/`Array.isArray`/shape guards on typed parameters, typed callback results or typed declarations). Validate only at decided trust boundaries (wire input, schema-checked arguments and params).
- Never compare values by serializing them (`JSON.stringify`, canonical JSON, a joined text key): it allocates on every comparison, also when nothing changed. Compare by identity where the value is shared, else field by field (a set of names: same size and each name in the other). Where a text key is unavoidable (a `Map` key), build it once and keep it.
- Inline single-line helpers that have only one call site.
- Check node_modules for external API types; don't guess.
- **No inline imports** (`await import()`, `import("pkg").Type`, dynamic type imports). Top-level imports only.
- In `packages/coding-agent`, resolve package assets through helpers in `src/config.ts`. Do not use `__dirname` directly; the helpers account for source checkouts, npm installations, and standalone binaries.
- Never remove or downgrade code to fix type errors from outdated deps; upgrade the dep instead.
- Use only erasable TypeScript syntax (Node strip-only mode) in code checked by the root config (`packages/*/src`, `packages/*/test`, `packages/coding-agent/examples`): no parameter properties, `enum`, `namespace`/`module`, `import =`, `export =`, or other constructs needing JS emit. Use explicit fields with constructor assignments.
- Always ask before removing functionality or code that appears intentional.
- Do not add compatibility shims for unrequested upstream behavior. Durable OpenZen formats
  (settings, sessions, JSON events, extension APIs) still follow the versioning and migration
  rules in the settings schema, `src/core/session-versions.ts`, and the extension API version;
  do not use "no backward compatibility" as a reason to bypass them.
- Never hardcode key checks (e.g. `matchesKey(keyData, "ctrl+x")`). Add defaults to `TUI_KEYBINDINGS` (`packages/tui`) or `APP_KEYBINDINGS` (`packages/coding-agent`) so they stay configurable.
- Never modify `packages/ai/src/models.generated.ts` directly; update the catalog definitions in `packages/ai/catalog/` instead (see its README), then regenerate. Including the resulting `models.generated.ts` diff is always OK, even if regeneration includes unrelated upstream model metadata changes. The generated model data in `packages/ai/src/providers/data/` is committed so builds and CI are reproducible: refresh it deliberately with `npm run hydrate:model-data` (or `npm run build`) and commit the result together with the catalog change that needs it.

## Source of Truth

- Code, tests, and runtime behavior are authoritative. Do not treat local `docs/` files as a plan or specification.
- Retired roadmaps, Gate A/B language, review guides, and design-log entries are historical notes. Do not follow them, and do not spend time restoring or updating them unless the user asks.
- When a decision is not visible in code, ask the user. Do not infer the current plan from local docs.

## Current Direction

- Feature code lives in `packages/coding-agent/src/<feature>/`: one top-level directory per feature, not a shared `features/` group and not `core/extensions/builtin/`.
- Each feature exports `default function (pi: ExtensionAPI)` from `index.ts` and is registered in `src/extensions/index.ts` as a `FeatureModule`.
- Every `FeatureModule.id` is listed in `src/extensions/feature-ids.ts`; the feature directory contains `provenance.json`, and `npm run check:features` validates the registry, manifest, reference pins, and baselines.
- Port behavior from oh-my-pi/senpi into a complete vertical slice: domain, tool, UI, settings, tests, and provenance. Do not copy their runtime, native layer, JSX TUI, or build system.
- Keep Node/TypeScript only: no Bun runtime, no native addons, no SQLite, and no second TUI. Use Node equivalents and the existing OpenZen components.
- Before porting a feature, record every reference source, commit, path, decision, and deviation in `packages/coding-agent/src/<feature>/provenance.json`. `UPSTREAM.md` is only the pi backport ledger.
- Do not add feature-specific branches to `core/`. When a feature cannot be expressed through the extension API, add a generic seam with tests.
- Do not copy whole core files (`agent-session.ts`, `extensions/*`, `modes/rpc/*`) from siblings. Extract the capability and adapt it to OpenZen's contracts.

## Product Position

OpenZen is its own long-term product. It is not an oh-my-pi or senpi adapter, compatibility layer, vendor tree, or glue package.

- oh-my-pi and senpi are complete reference implementations. Use their designs, behavior, edge cases, and tests to save design time. Do not redo feature design from scratch to appear original.
- Reuse reference code only when it is low-risk and high-benefit. Reused code must be adapted to OpenZen types, paths, naming, UI renderers, error semantics, and attribution; no whole-file copying. If it cannot be reused, write OpenZen-native code from the design.
- Contracts serve OpenZen features. Derive each contract from what a feature needs; do not build an abstraction layer to fit oh-my-pi's or senpi's code shape.
- When references conflict, choose what is best for OpenZen's long-term development. OpenZen's own contracts may change; "OpenZen wins" is not the default.
- Do it now when doing it now and doing it in a subsequent cycle have the same benefit, or when delaying risks losing a convention. Do not accept a half-implementation followed by a subsequent refactor unless a hard technical dependency requires it.
- The runtime boundary is fixed: Node/TypeScript, one runtime, Windows-first. No Bun runtime, native addon, SQLite, or second TUI.
- Extension UI forms are structured data (`ExtensionFormRequest`/`ExtensionFormResult`), not HTML/JSX. `form` is a required host method; a host that cannot draw one returns `unavailable` (`headless` or `host_unsupported`), and RPC clients opt in with `set_ui_support`.
- The existing 124 foundation commits are not reverted or rewritten: identity, persistence, the approval gate, versioning, UI primitives, skills, and CI. Keep the internal `@openzenhq/pi-*` package names.
- The workflow is: produce the nine-contract implementation plan first, not a feature inventory and not an oh-my-pi port plan; scan senpi (primary) and oh-my-pi (when its design is better) file by file; classify every contract decision as reuse-openzen (change an existing OpenZen implementation), reuse-reference (adapt reference code), adapt-design, rewrite-from-design, or reject; record external references in the feature's `provenance.json`; review the plan before implementation.

## Brand

User-visible identity comes from `packages/coding-agent/src/config.ts`: `APP_NAME`, `CONFIG_DIR_NAME`, and `SITE_URL`. Package metadata (`piConfig` in `packages/coding-agent/package.json`) drives the app name and config directory, so do not hardcode either in messages.

- Messages, usage text, and tests use `APP_NAME` and `CONFIG_DIR_NAME`, never the literal `openzen` or `.openzen`.
- Feature URLs (version check, remote model catalog, shared sessions, managed installer, changelog) derive from `SITE_URL`.
- Static JSON that editors read directly carries a literal `$schema` URL: the bundled theme JSON files. Update that URL together with `SITE_URL`; runtime code and generated schemas derive from `SITE_URL`.
- Provider attribution and the `User-Agent` product name live in `packages/ai/src/utils/identity.ts`.
- Internal packages use the `@openzenhq/` scope with their original `pi-` names; only `openzen` is published, so those names never reach npm. Extensions may import either that scope or the upstream `@earendil-works/` (or older `@mariozechner/`) alias; the extension module registry maps all of them to the same bundled modules.
- Keep the internal `@openzenhq/pi-*` package names. Do not rename them to the upstream scope, drop the `pi-` suffix, or publish them.

### Extension module aliases

The single source of truth is `packages/coding-agent/src/core/extensions/extension-modules.ts`. It holds every specifier as data; the loader, the virtual module map, the resource loader, and the source runtime derive their maps from it.

- No other file under `packages/*/src` may import `@earendil-works/*` or `@mariozechner/*`. `npm run check:aliases` enforces this at the import-specifier level; it ignores comments, URLs, package metadata, tests, and lockfiles.
- The upstream theme key in `modes/interactive/theme/theme.ts` is a `Symbol.for` compatibility constant, not an import; keep it separate from the registry.
- Kill criterion: the upstream rows exist only for extensions that still import upstream pi names. Remove them when the supported extension corpus no longer uses them; removing a row is a migration, not a baseline edit.

## Documentation

- `README.md` is the product documentation shipped to npm; `SITE_URL` hosts longer guides.
- `packages/coding-agent/docs` is not shipped in the package, the binary, or the system prompt. Do not add a docs tree back without a packaging decision.
- User-visible auth guidance points at the README; codemode guidance points at `SITE_URL`. Never point either at a bundled docs file.

## Foundation Baselines

Two kinds of baseline exist; do not mix them.

- **Contract baselines** freeze durable formats and security decisions: settings keys, per-feature settings versions, session entry tags, feature session entries, the environment allowlist, built-in tool approval/targets, feature manifests, and reference pins. A rename or type change is a migration plus a retirement entry, never a hand-edited JSON row.
- **Debt baselines** count known identity debt: Pi literals that are not attribution. They are shrink-only. They are not contracts; UI copy, layout snapshots, internal names, and implementation details never enter them.

Both use `--accept-new --reason <text>` for growth and `--update` only to shrink; `npm run check` never passes either flag. Demote a soft check to a warning only when it actually blocks a refactor, and record the trigger that restores it.

### Foundation closeout (PR #11)

The nine foundation contracts are implemented. These review items are closed and pinned by tests; reopen one only with a new failing test, then update this table.

| Area | Closed behavior | Evidence |
|---|---|---|
| Feature settings | Per-namespace schema version, so one feature's migration cannot invalidate another's data. | `test/feature-settings-migration.test.ts`, `test/feature-settings-concurrency.test.ts`; `check:schemas` |
| Jobs | Settled-only retention cap; a completed result is not evicted by newer jobs. | `test/jobs/registry.test.ts` |
| Session entries | Typed custom entries and active-turn checks are enforced at `ctx.session`. | `test/session/feature-session-registration.test.ts`, `test/extensions/session-facade.test.ts` |
| Forms and shortcuts | Invalid form values are rejected; shortcut contexts cannot fire in the wrong host. | `test/extension-form.test.ts`, `test/rpc-form.test.ts`, `test/suite/extension-shortcut-ui-events.test.ts` |
| Approval targets | Targets are re-derived and compared after a prompt; path and network scope checks fail closed. | `test/approval/*.test.ts` |
| Feature manifests | Manifest/runtime disagreement fails `check:features` and the feature harness. | `scripts/check-features.test.mjs`, `test/suite/feature-harness.test.ts` |

Accepted limits: raw `sessionManager` stays readable (read-only surface, not an authorization boundary); the RPC client has no form renderer (returns `unavailable` unless it opts in); IME and real Windows volume keys are verified manually; `check:features` can warn under packed refs. Each limit reopens only through its named trigger.

## Reviews

- When reviewers (subagents or other sessions) report while others are still reviewing, do not summarize or relay their findings piecemeal. Wait until every report is in, then give one report that covers all of them.

## Commands

- After code changes (not docs): `npm run check` (full output, no tail). It is read-only. Fix all errors, warnings, and infos before committing; use `npm run check:fix` for lint and formatting repairs, then rerun `npm run check`. Does not run tests.
- `check:identity` and `check:foundation` maintain reviewed baselines. `--update` shrinks only; adding an entry requires `--accept-new --reason <text>`. `npm run check` never passes either flag.
- `check:features` validates every feature's `provenance.json` against the registry, `scripts/foundation/references.json`, the settings baseline, and the feature session-entry baseline. It reads TypeScript through the AST scanner and never executes feature code.
- `check:aliases` rejects `@earendil-works/*` and `@mariozechner/*` imports in `packages/*/src` outside the extension module registry. The registry stores the names as data, so it needs no file exception.
- Run `npm run build` whenever something needs built output (`dist/`): tests or benchmarks that import built packages. `npm run build` refreshes model data from provider catalogs and needs network access; use `npm run build:offline` when `packages/ai/src/providers/data/` is already present. Never use a build to type check or lint: that is `npm run check`, the preferred check.
- Never run `npm test` unless requested by the user.
- Never run the full vitest suite directly: it includes e2e tests that activate when endpoint/auth env vars are present. For all non-e2e tests, run `./test.sh` from the repo root; it runs `packages/*` only and needs a POSIX shell. Without one, run a package's suite from that package's directory. Otherwise run specific tests from the package root:
  - Vitest: `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/specific.test.ts`
  - `packages/tui` (`node:test`): `node --test test/specific.test.ts`
- If you create or modify a test file, run it and iterate on test or implementation until it passes.
- For `packages/coding-agent/test/suite/`, use `test/suite/harness.ts` + the faux provider. No real provider APIs, keys, or paid tokens.
- When regressions tests for fixing a github issue, add a comment with the github issue number next to the test.
- For ad-hoc scripts, `write` them to a temp file (e.g. `/tmp`), run, edit if needed, remove when done. Don't embed multi-line scripts in `bash` commands.
- Never commit unless the user asks.

## Dependency and Install Security

- Treat npm dep and lockfile changes as reviewed code. Direct registry deps, including internal workspace deps, stay pinned to exact versions.
- When updating `undici`, you MUST read its changelog/release notes for the target version and evaluate whether any changes may affect functionality before applying the update.
- Hydrate/update locally with `npm install --ignore-scripts`; clean/CI-style with `npm ci --ignore-scripts`. Don't run lifecycle scripts unless the user asks.
- If dep metadata changes, refresh `package-lock.json` with `npm install --package-lock-only --ignore-scripts`.
- If `packages/coding-agent/install-lock/` needs regen, run `node scripts/generate-coding-agent-install-lock.mjs` (verify with `--check` or `npm run check`). New deps with lifecycle scripts require review and an explicit allowlist entry in that script; never add one silently.
- Pre-commit blocks lockfile commits unless `OPENZEN_ALLOW_LOCKFILE_CHANGE=1`. Don't bypass unless the user wants the lockfile change committed.

## Git

Multiple OpenZen agent sessions may be running in this cwd at the same time, each modifying
different files. Git operations that touch unstaged, staged, or untracked files outside your own
changes will stomp on other sessions' work. Follow these rules:

Committing:

- Only commit files YOU changed in THIS session.
- Stage explicit paths (`git add <path1> <path2>`); never `git add -A` / `git add .`.
- Before committing, run `git status` and verify you are only staging your files.
- `packages/ai/src/models.generated.ts` may always be included alongside your files.
- Message format: `{feat,fix,docs}[(ai,tui,agent,coding-agent)]: <commit message> (optionally multiple lines)`. Message is informative and concise.

Never run (destroys other agents' work or bypasses checks):

- `git reset --hard`, `git checkout .`, `git clean -fd`, `git stash`, `git add -A`, `git add .`, `git commit --no-verify`.

If rebase conflicts occur:

- Resolve conflicts only in files you modified.
- If a conflict is in a file you did not modify, abort and ask the user.
- Never force push.

## Issues and PRs

OpenZen has no automated contributor gate: issues and pull requests are reviewed by maintainers.
See `CONTRIBUTING.md` for the current policy.

When reviewing PRs:

- Do not run `gh pr checkout`, `git switch`, or otherwise move the worktree to the PR branch unless the user explicitly asks.
- Use `gh pr view`, `gh pr diff`, `gh api`, and local `git show`/`git diff` against fetched refs to inspect PR metadata, commits, and patches without changing branches.
- If you need PR file contents, fetch/read them into temporary files or use `git show <ref>:<path>` without switching branches.

When creating issues:

- Add `pkg:*` labels for affected packages (`pkg:agent`, `pkg:ai`, `pkg:coding-agent`, `pkg:tui`); use all that apply.

When posting issue/PR comments:

- Write the comment to a temp file and post with `gh issue/pr comment --body-file` (never multi-line markdown via `--body`).
- Keep comments concise, technical, in the user's tone.
- End every AI-posted comment with the AI-generated disclaimer line specified by the originating prompt (e.g. `This comment is AI-generated by `/wr``).

When closing issues via commit:

- Include `fixes #<number>` or `closes #<number>` in the message so merging auto-closes the issue. For multiple issues, repeat the keyword per issue (`closes #1, closes #2`); a shared keyword (`closes #1, #2`) only closes the first.

## Testing OpenZen's interactive mode with tmux

For testing the interactive mode, load and follow [.openzen/skills/interactive-testing.md](.openzen/skills/interactive-testing.md).

## Changelog

Location: `packages/*/CHANGELOG.md` (one per package).

Sections under `## [Unreleased]`: `### Breaking Changes` (API changes requiring migration), `### Added`, `### Changed`, `### Fixed`, `### Removed`.

Rules:

- All new entries go under `## [Unreleased]`. Read the full section first and append to existing subsections; never duplicate them.
- Released version sections (e.g. `## [0.12.2]`) are immutable; never modify them.
- Do not create changelog entries when the work targets a branch other than `main`

Attribution:

- Internal (from OpenZen issues): `Fixed foo bar ([#123](https://github.com/openzenhq/openzen/issues/123))`
- External OpenZen contributions: `Added feature X ([#456](https://github.com/openzenhq/openzen/pull/456) by [@username](https://github.com/username))`
- Upstream pi fix/port: name the upstream source explicitly, for example
  `Ported fix from [pi#123](https://github.com/earendil-works/pi/issues/123).`

## Releasing

OpenZen has no approved release process yet. Do not run `npm publish`, release scripts, or inherited pi release instructions. If the user asks to prepare a release, stop and ask for the release plan.

## User Override

If the user's instructions conflict with any rule in this document, ask for explicit confirmation before overriding. Only then execute their instructions.
