# OpenZen Foundation Contracts Implementation Plan

> **For agentic workers:** This plan freezes nine foundation contracts before feature work starts. Follow it task-by-task; do not start feature implementation from this document. Steps use checkbox (`- [ ]`) syntax only where a milestone has executable acceptance criteria.

**Goal:** Give OpenZen one final, testable shape for feature registration, tools, tool context, approval targets, UI forms, feature settings, jobs, typed session entries, and reference provenance, so every feature is a vertical slice of one contract set instead of a new core seam.

**Architecture:** Keep the existing pi-derived foundation (extension runner, approval gate, settings manager, session tree, TUI primitives) and change it only at named seams. References from senpi and oh-my-pi supply behavior and edge cases; no senpi or oh-my-pi package, runtime, JSX tree, native layer, or SQLite store is imported, vendored, or adapted as a compatibility layer. New feature-facing capabilities are exposed through `ExtensionContext` and a session-scoped job registry; approval remains the single decision point for tool calls.

**Tech stack:** Node 22.19, TypeScript (erasable syntax only), TypeBox, existing `@openzenhq/pi-*` packages, existing `@openzenhq/pi-tui` components, Vitest plus the faux provider harness in `packages/coding-agent/test/suite/harness.ts`.

**Spec:** The task brief for OpenZen's nine foundation contracts. This document is the decision record; code, tests, and runtime behavior remain authoritative for OpenZen's current state.

**Baseline:** OpenZen `main` at `cfd7e4a9b26d0eef9a1144155da8425072c91e44` (2026-12-03), clean tree. The existing 124 commits are foundation and are not reverted or rewritten.

## Global Constraints

- Node/TypeScript, one runtime. No Bun runtime, no new native addon, no SQLite, no second TUI, no JSX runtime.
- Internal package names stay `@openzenhq/pi-*`. The only published package is `openzen`.
- Windows-first. Every path, URL, line-ending, file-lock, and terminal-width behavior is tested on Windows semantics.
- Approval, persistence, and identity guarantees stay intact. Changes to those areas are explicit in this plan and covered by tests.
- Feature code lives in `packages/coding-agent/src/<feature>/`; infrastructure extensions stay in `packages/coding-agent/src/extensions/`.
- Feature modules are built-in inline extensions: `export default function (pi: ExtensionAPI)` from `index.ts`, registered in `packages/coding-agent/src/extensions/index.ts`.
- No `any` unless required by an external type. No inline imports. Erasable TypeScript syntax only.
- A feature is a vertical slice: domain, tool, UI, settings, typed session state, jobs when needed, tests, and provenance. A feature that cannot be expressed through these contracts adds one generic seam with tests, not a feature-specific branch in `core/`.
- No code, test, config, generated file, or lockfile is changed by this planning task. This document is the only deliverable.

## Review Focus

These are the failure modes most likely to survive unit tests if the contracts are built loosely; each line is pinned by the tests named in its contract section.

1. A first-party feature tool declares `read` and no derivable target, or declares `session.read` for another feature's `customType`, and the approval gate silently allows it. Pinned by the feature-trust, target-derivation, and session-target tests in 3.4.
2. A network or subagent grant is remembered too broadly: a GET grant covers a POST, an agent-scoped grant covers a different agent, or a task grant covers an arbitrary task. Pinned by the grant matrix in 3.4.
3. A form in a headless or RPC host blocks forever, or a timed-out form submits partial required values and triggers an action. Pinned by the headless/timeout matrix in 3.5.
4. Two processes write different feature settings and one write is lost, or an invalid feature value is read instead of defaulted. Pinned by the concurrency and quarantine tests in 3.6.
5. A custom entry written on an abandoned branch is restored into the active branch's feature state, or a job result is delivered to a replaced session. Pinned by the branch-isolation and restore tests in 3.7 and 3.8.

---

## Revision After Review

This revision applies the reviewer's required fixes and records them so a subsequent session does not re-litigate them.

1. The single `reuse-modify` label is split into `reuse-openzen` (change an existing OpenZen implementation in place) and `reuse-reference` (adapt senpi/oh-my-pi code after a low-risk/high-benefit review). `adapt-design`, `rewrite-from-design`, and `reject` keep their meanings. Contract counts use the five-label vocabulary; a feature manifest uses the four external-reference labels (`reuse-openzen` is a plan category, not an external repo row).
2. The `session` approval target no longer auto-allows arbitrary session reads. A read target must name the feature's own `customType`; another feature's entries, user messages, and untyped history are denied. Name/label writes stay `write` tier.
3. Feature trust is scoped to the `FEATURE_IDS` set, not every `source === "builtin"` tool. `codemode`, `tool-search`, `llama`, and other infrastructure extensions are not trusted feature tools; MCP keeps its separate `write` rule.
4. Contract 4's target types and runtime now land together in M1. M1 is contracts 1, 2, 4, and 9; M2 is contracts 3, 6, 7, and 8; M3 is contract 5. There is no milestone where the type accepts a target the gate does not understand.
5. The feature-directory question is removed from open questions: `src/<feature>/` is decided and recorded in `AGENTS.md` and section 1.3.
6. The product position is written into `AGENTS.md` (the file subsequent agents read) and section 1.3, so a subsequent session does not turn OpenZen into an OMP adapter or drift from the reference-use rules.
7. Contract 2 gains a rejected-field consumer audit: every rejected oh-my-pi/senpi field names the target features that do not need it and the trigger that would reopen the decision. Rejections are intentional limits with conditions, not unexplained permanent bans.
8. `plans/contracts-foundation.md` is un-ignored by a narrow `.gitignore` exception so the plan can be committed and handed off.

---

## 1. Goal and Non-Goals

### 1.1 Goal

Freeze the nine contracts with final TypeScript interfaces, final file locations, and final test boundaries. A feature author must be able to answer, without reading `core/`:

- Where do I put the feature, and how is it registered?
- What may a tool declare, and what does its `execute()` receive?
- How do I read settings, read and append typed session state, label entries, and show UI?
- What is an approval target, and what happens to my tool's grants?
- How do I start, observe, cancel, and restore background work?
- How is the reference I ported from recorded and validated?

### 1.2 Non-goals

- Not a feature inventory. Task, Vision, Web, and other features appear only as consumers of the contracts.
- Not an oh-my-pi or senpi porting plan. No adapter package, vendor directory, or compatibility layer.
- Not a rewrite of `agent-session.ts`, `modes/rpc/*`, persistence, identity, or the extension loader.
- Not an implementation of the Task feature. Contract 7 fixes the job interface; the Task feature supplies the subagent job runner behind that interface.
- Not a release or changelog plan. Changelog entries follow the repository rules when implementation lands.

### 1.3 Product position (fixed)

This is the owner's position; it is recorded in `AGENTS.md` so every subsequent agent reads it before planning.

- OpenZen is its own long-term product, not an oh-my-pi/senpi adapter, compatibility layer, vendor tree, or glue package.
- oh-my-pi and senpi are complete answers to feature design. Use their designs, behavior, edge cases, and tests. Reuse code when it is low-risk and high-benefit, adapted to OpenZen types, paths, naming, UI, error semantics, and attribution; otherwise write OpenZen-native code from the design. Do not rewrite to appear original.
- Contracts serve OpenZen features. Derive them from feature needs; do not build an abstraction layer to fit OMP's code shape.
- When references conflict, choose what is best for OpenZen's long-term development. OpenZen's contracts may change; "OpenZen wins" is not the default.
- Do it now when now and a subsequent cycle have the same benefit, or when delaying risks losing a convention. No half-implementation followed by a refactor unless a hard technical dependency requires it.
- The runtime boundary is fixed: Node/TypeScript, one runtime, Windows-first; no Bun runtime, native addon, SQLite, or second TUI.
- The existing 124 commits are foundation: identity, persistence, the approval gate, versioning, UI primitives, skills, and CI. Keep them and the internal `@openzenhq/pi-*` names; do not revert or rewrite unrelated foundation.
- Workflow: nine-contract plan first, not a feature inventory or OMP port plan; scan senpi (primary) and oh-my-pi (when better) file by file; classify reuse-openzen, reuse-reference, adapt-design, rewrite-from-design, or reject; review the plan before implementation.

---

## 2. Reference Sources, Commits, and Scanning Method

### 2.1 Repository states

| Repository | Branch | Commit | Date | License | Use |
|---|---|---|---|---|---|
| OpenZen | `main` | `cfd7e4a9b26d0eef9a1144155da8425072c91e44` | 2026-12-03 | MIT | Current truth |
| senpi | `main` | `0ed4b06a232f555fa6689f95aee1dae32f7c2241` | 2026-12-02 | MIT | Primary reference |
| oh-my-pi | `main` | `8113bb7815e0196a30e170aa09e96325844c50c0` | 2026-12-02 | MIT | Secondary reference |
| pi | `main` | `e00d10b5cc01072b4e91c323ed90b67d6cd5995f` | 2026-12-02 | MIT | Baseline comparison; OpenZen's actual base is `b9aae35961ad04dac4eba04fd64e66678efe9d12` (pi v1.7.0 + 29 commits) per `UPSTREAM.md` |

`pi` is checked out at current upstream HEAD, but OpenZen is a fork of the base commit above, not of `e00d10b`. References to "pi baseline" mean `b9aae359`; `e00d10b` was read only to confirm that upstream does not already contain a contract OpenZen would be duplicating.

### 2.2 Reference ledger

Every reference citation below uses one of these IDs. The ID carries the exact path and commit; a line number in the text refines it. Nothing in this plan cites a directory name alone.

| ID | Repository and commit | Path(s) read |
|---|---|---|
| S1 | senpi `0ed4b06a` | `packages/coding-agent/src/core/extensions/builtin/index.ts`; `packages/coding-agent/src/core/builtin-extension-selection.ts`; `packages/coding-agent/src/core/resource-loader.ts` |
| S2 | senpi `0ed4b06a` | `packages/coding-agent/src/core/extensions/types.ts` |
| S3 | senpi `0ed4b06a` | `packages/coding-agent/src/core/extensions/builtin/permission-system/types.ts`; `evaluate.ts`; `parsers.ts`; `non-interactive.ts`; `storage.ts` |
| S4 | senpi `0ed4b06a` | `packages/coding-agent/src/core/extensions/builtin/ask-user/tool.ts`; `pending.ts`; `format.ts`; `render.ts` |
| S5 | senpi `0ed4b06a` | `packages/coding-agent/src/core/run-background-jobs.ts` |
| S6 | senpi `0ed4b06a` | `packages/coding-agent/src/core/extensions/builtin/job-widgets/types.ts`; `public.ts`; `session-host.ts`; `view-types.ts` |
| S7 | senpi `0ed4b06a` | `packages/coding-agent/src/core/extensions/builtin/session-liveness/state.ts`; `connect.ts`; `child-tasks.ts` |
| S8 | senpi `0ed4b06a` | `packages/coding-agent/src/core/session-manager.ts`; `packages/coding-agent/src/core/session-loader.ts` |
| S9 | senpi `0ed4b06a` | `packages/coding-agent/src/core/settings-manager.ts`; `packages/coding-agent/src/core/settings-shapes.ts`; `packages/coding-agent/src/core/settings-retired-keys.ts` |
| S10 | senpi `0ed4b06a` | `changes/unreleased/README.md`; `packages/coding-agent/src/changes.md`; `packages/coding-agent/src/core/extensions/changes.md`; repository `AGENTS.md` tracker policy |
| S11 | senpi `0ed4b06a` | `packages/coding-agent/src/index.ts`; `packages/coding-agent/src/client/index.ts` (public SDK surface; `src/sdk/` does not exist) |
| O1 | oh-my-pi `8113bb78` | `packages/agent/src/types.ts` (`AgentTool` at 1216, `AgentToolContext` at 1172, `ToolApproval` at 1146) |
| O12 | oh-my-pi `8113bb78` | `packages/ai/src/types.ts` (`Tool` at 1844-1880) |
| O2 | oh-my-pi `8113bb78` | `packages/coding-agent/src/extensibility/extensions/types.ts`; `loader.ts`; `runner.ts`; `wrapper.ts` |
| O3 | oh-my-pi `8113bb78` | `packages/coding-agent/src/tools/approval.ts`; `approval-targets.ts`; `approval-cache.ts`; `search-approval-targets.ts` |
| O4 | oh-my-pi `8113bb78` | `packages/coding-agent/src/tools/html-form/parse.ts`; `data.ts`; `packages/coding-agent/src/ui/forms/html-form/model.ts`; `countdown.ts` |
| O5 | oh-my-pi `8113bb78` | `packages/coding-agent/src/modes/view-model/overlays/ask-dialog.ts`; `packages/coding-agent/src/ui/overlays/panels/ask-dialog.tsx` |
| O6 | oh-my-pi `8113bb78` | `packages/coding-agent/src/ui/tools/contract.ts`; `registry.ts`; `default.tsx`; `packages/coding-agent/src/ui/forms/html-form/html-form.tsx` |
| O7 | oh-my-pi `8113bb78` | `packages/coding-agent/src/session/session-entries.ts`; `session-migrations.ts`; `session-manager.ts` (entry append, branch, restore) |
| O8 | oh-my-pi `8113bb78` | `packages/coding-agent/src/async/job-manager.ts`; `packages/coding-agent/src/session/async-job-delivery.ts`; `async-job-views.ts`; `agent-session-types.ts` |
| O9 | oh-my-pi `8113bb78` | `packages/coding-agent/src/task/types.ts`; `task/index.ts`; `task/spawn-policy.ts`; `task/model-approval.ts`; `task/settings.ts` |
| O10 | oh-my-pi `8113bb78` | `packages/coding-agent/src/config/registry.ts`; `config/all-settings.ts`; `config/settings-defs.ts`; `config/settings.ts` |
| O11 | oh-my-pi `8113bb78` | `packages/coding-agent/src/extensibility/inventory/types.ts`; `extension-dashboard.ts`; `inspector-model.ts` |
| P1 | pi `b9aae359` | `packages/coding-agent/src/core/extensions/types.ts` (ToolDefinition at 605, ExtensionContext at 351, ExtensionToolContext at 409) |
| P2 | pi `b9aae359` | `packages/agent/src/types.ts` (`AgentTool` at 478) |
| P3 | pi `b9aae359` | `packages/coding-agent/src/core/extensions/types.ts` (`ExtensionUIContext` at 169; `ExtensionContext` at 351) |

### 2.3 Scanning method

- OpenZen: every file under `packages/coding-agent/src` was listed (295 files, 87,526 lines); every file that declares a contract in this plan was read in full, and its symbols were traced to call sites in `agent-session.ts`, `extensions/loader.ts`, `extensions/runner.ts`, the modes, and the tests.
- senpi: every file under `src/core/extensions/` (including all `builtin/` subdirectories), the flat `src/core/` files named in S8/S9, the extension-facing parts of `src/modes/`, and the change-log policy files were enumerated; the contract files were read in full. `src/sdk/` does not exist; S11 is the actual public SDK surface.
- oh-my-pi: every file under `src/tools/`, `src/session/`, `src/ui/`, `src/extensibility/`, `src/config/`, `src/task/`, and `src/async/` was enumerated; the files in O1-O11 were read in full. Bun-native, JSX, native, and SQLite implementations were read to extract behavior, not to reuse code.
- pi: the baseline contract files P1/P2 were read to separate what OpenZen inherited from what OpenZen added.
- OpenZen `docs/` was not read as a plan or specification. Only `AGENTS.md` (repository instructions), `UPSTREAM.md` (pi base and backport policy), and the source/tests were used as current truth.
- For each contract, the reference code was classified with the ten reuse criteria in section 3.0. No reference file is copied whole; a `reuse-reference` row adapts specific code. The five labels are:
  - **reuse-openzen**: an existing OpenZen implementation is kept and changed in place.
  - **reuse-reference**: actual senpi/oh-my-pi code is adapted and reused after the criteria pass; the manifest names the exact file/commit, the OpenZen adaptations (types, paths, naming, UI, error semantics), the tests, and the attribution.
  - **adapt-design**: behavior, edge cases, and tests are taken from a reference while OpenZen-native code is written.
  - **rewrite-from-design**: the reference implementation is structurally unusable (Bun, JSX, HTML, SQLite, or a different runtime) and is rewritten from the design.
  - **reject**: the reference decision is not used.
  The original single `reuse-modify` label is split into `reuse-openzen` and `reuse-reference` per review. Contract counts use all five; a feature manifest uses the four external-reference labels, because `reuse-openzen` describes changing OpenZen's own code and a manifest cites only senpi/oh-my-pi/pi. No reference file is copied whole.

---

## 3. Contract Decisions

### 3.0 Reuse criteria and summary

Each contract is scored against the ten criteria in the task brief. The decision column is the strongest classification that survives all criteria.

| Contract | License | Runtime | Host coupling | Adaptation surface | Core impact | Verifiable with faux session | Code quality | Node/Windows | Benefit | Risk | Decision |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1. Feature module, registration, provenance | MIT | Node/TS | None | Imports/types/registry | Low | Yes | Clear | Yes | Medium | Low | **adapt-design** (senpi registry metadata) + **rewrite-from-design** (provenance) + **reject** (senpi tracker format) |
| 2. Tool contract | MIT | Node/TS | None | Type fields | Low | Yes | Clear | Yes | Medium | Low | **reuse-openzen** (OpenZen `ToolDefinition`) + **adapt-design** (selected senpi fields); OMP wholesale **reject** |
| 3. Tool context / session facade | MIT | Node/TS | None | Type fields + binding | Low | Yes | Clear | Yes | High | Medium | **reuse-openzen** (OpenZen `ExtensionToolContext`) + **adapt-design** (OMP job views) + **rewrite-from-design** (session facade) |
| 4. Approval targets | MIT | Node/TS | None | Resolver/wrapper/cache/audit | Medium | Yes | Clear | Yes | High | Medium | **reuse-openzen** (OpenZen gate) + **reuse-reference** (OMP URL classifier) + **adapt-design** (subagent exec tier) + **reject** (senpi permission system, SQLite cache) |
| 5. UI primitives (`form`) | MIT | Node/TS | None | Types + TUI/RPC renderers | Low | Yes | Clear | Yes | High | Medium | **reuse-reference** (OMP field validation) + **adapt-design** (senpi question) + **rewrite-from-design** (TUI/RPC); HTML form **reject** |
| 6. Feature settings | MIT | Node/TS | None | Schema/manager/registry | Medium | Yes | Clear | Yes | High | Medium | **reuse-openzen** (OpenZen `SettingsManager`) + **adapt-design** (OMP per-domain settings modules) + **reject** (senpi shapes/dynamic blob) |
| 7. Job/subagent interface | MIT | Node/TS | None | New core module | Medium | Yes | Clear | Yes | High | Medium | **adapt-design** (OMP `AsyncJob`, senpi `RunBackgroundJob`) + **rewrite-from-design** (registry) |
| 8. Session extension points | MIT | Node/TS | None | Entry field + helper | Medium | Yes | Clear | Yes | High | Medium | **reuse-openzen** (OpenZen `CustomEntry`) + **adapt-design** (OMP branch/leaf) + **rewrite-from-design** (typed layer) |
| 9. Reference evaluation, harness, provenance | MIT | Node/TS | None | Scripts/tests/manifest | Low | Yes | Clear | Yes | High | Low | **reuse-openzen** (OpenZen `check-foundation`) + **adapt-design** (senpi change discipline) + **rewrite-from-design** (manifest/harness) + **reject** (senpi format) |

Decision counts for the reference decisions recorded in this plan: **6 reuse-openzen**, **2 reuse-reference**, **9 adapt-design**, **6 rewrite-from-design**, **6 reject**. Counts are one per contract per decision category: a contract that has several reference rows, several rewrite surfaces, or two reject reasons still counts once in that category. Appendix A lists the reference rows; it is not a one-row-per-count ledger.

### 3.1 Contract 1: Feature module, registration, provenance

#### Current OpenZen

- Feature code lives in `packages/coding-agent/src/<feature>/`; `AGENTS.md` says one top-level directory per feature, not a shared `features/` group and not `core/extensions/builtin/` (`AGENTS.md:45`).
- A feature exports `default function (pi: ExtensionAPI)` from `index.ts` and is registered in `packages/coding-agent/src/extensions/index.ts` (`AGENTS.md:46`). The current registry is `builtInExtensions: InlineExtension[]` with four infrastructure entries (`src/extensions/index.ts:7-14`).
- `InlineExtension` supports `name`, `factory`, `hidden`, `replaceable`, `builtin` (`src/core/extensions/types.ts:2170-2198`). Built-in extension code is resolved from `builtin:<name>` paths by `DefaultResourceLoader` (`src/core/resource-loader.ts:369,425,775-790`) and injected from `src/main.ts:625`.
- No feature registry type exists. No per-feature provenance manifest exists. `UPSTREAM.md` records only the pi base and backports; `AGENTS.md:49` says to record feature source/commit/deviations in `UPSTREAM.md`, which would make one shared table the collision point for every feature port.
- `scripts/check-foundation.mjs` validates settings, session entry tags, environment access, identity, and built-in tool approval/target declarations (`scripts/check-foundation.mjs:484-528`). It does not validate feature modules or feature references.

#### References

- senpi `BuiltinExtensionFactory { id, factory, requires?, internal? }` and the ordered `builtinExtensions` array; order is load-bearing and comments record why (`S1:63-73,84-165`). Builtin selection is an enabled allowlist/disabled denylist, with `requires` pulling internal builtins into the final set (`S1` `src/core/builtin-extension-selection.ts:3-40`; `src/core/resource-loader.ts:1052-1099`).
- senpi's multi-file builtins use `<dir>/index.ts` as the factory or re-export another module (`S1` `builtin/ask-user/index.ts:1`; `builtin/job-widgets/index.ts:1-31` vs the registry importing `./job-widgets/extension.ts` directly). This confirms that the registry must import the factory module explicitly, not rely on a directory convention.
- senpi's provenance discipline is a change tracker, not a feature manifest: one `<pr-number>.md` fragment per PR, one block per log, four headings (`What changed`, `Why`, `Why an extension could not handle it`, `Expected merge conflict zones`), compiled only at release (`S10`). It exists to keep a fork mergeable against a pinned upstream, which is not OpenZen's model: OpenZen copies selected changes by hand and does not merge senpi or oh-my-pi.
- oh-my-pi has no feature registry or feature manifest; its central registries are settings domains (`O10` `config/all-settings.ts:51-104`) and the capability registry (`O11`; inventory records extension provenance, not feature provenance). Its `SourceInfo` is per-resource, not per-feature (`O2` `types.ts:1165`).
- pi baseline has no feature-module concept; built-in tools are registered directly.

#### Decision

- **adapt-design** the senpi registry metadata: keep OpenZen's `InlineExtension` registry, add a small `FeatureModule` wrapper with `id`, `factory`, `replaceable`, and `hidden`. Do not add `requires` or `internal` selection semantics: OpenZen feature modules are independent by contract, and its `disabledBuiltinExtensions`/`--no-extensions` surface is simpler than senpi's selection algorithm. A feature that needs another feature must move the shared capability into a generic seam, not declare a dependency.
- **rewrite-from-design** feature provenance: one machine-checked `provenance.json` per feature plus a reference-repository pin file. Reuse only the discipline of naming the exact changed paths, why the reference could not be used as-is, and the expected conflict surface, as manifest fields.
- **reject** senpi's `changes.md` format as the provenance mechanism: OpenZen has no upstream branch to merge, and the four-heading merge tracker would be stale prose.
- Keep `src/<feature>/` as the feature directory. A shared `src/features/` group was considered and rejected (section 8): it would contradict the current direction and add a move with no contract benefit.

#### Final interfaces

```ts
// packages/coding-agent/src/extensions/feature-ids.ts
// Pure data: approval.ts imports this without importing feature factories.
export const FEATURE_IDS: ReadonlySet<string> = new Set([
  // Every FeatureModule.id, e.g. "task".
]);
```

```ts
// packages/coding-agent/src/extensions/index.ts
import type { ExtensionFactory, InlineExtension } from "../core/extensions/types.ts";
import { FEATURE_IDS } from "./feature-ids.ts";
import mcpExtensionFactory from "./mcp/index.ts";

/** A first-party product feature. Infrastructure extensions stay in infrastructureExtensions. */
export interface FeatureModule {
  /** Directory name below src/; kebab-case; unique; not a reserved top-level name. */
  readonly id: string;
  /** The feature's default export from src/<id>/index.ts. */
  readonly factory: ExtensionFactory;
  /** An extension that registers a conflicting tool/command may replace this feature. Default false. */
  readonly replaceable?: boolean;
  /** Hidden from the startup Extensions list; still loaded as builtin:<id>. Default false. */
  readonly hidden?: boolean;
}

export const featureModules: readonly FeatureModule[] = [
  // Product features, in load order. Every id must be in FEATURE_IDS; the module-load
  // assertion below rejects a missing or extra id.
];

for (const feature of featureModules) {
  if (!FEATURE_IDS.has(feature.id)) throw new Error(`Feature module ${feature.id} is absent from FEATURE_IDS`);
}
if (FEATURE_IDS.size !== featureModules.length) {
  throw new Error("FEATURE_IDS and featureModules disagree");
}

// Existing llama.cpp, codemode, and tool-search entries, unchanged.
const infrastructureExtensions: readonly InlineExtension[] = [];

// The existing mcp entry, unchanged and kept last so its payload tap observes every
// co-resident mutation, including feature tools.
const mcpExtension: InlineExtension = { name: "mcp", factory: mcpExtensionFactory, replaceable: true, builtin: true };

export const builtInExtensions: readonly InlineExtension[] = [
  ...infrastructureExtensions,
  ...featureModules.map((feature) => ({
    name: feature.id,
    factory: feature.factory,
    builtin: true,
    ...(feature.replaceable ? { replaceable: true } : {}),
    ...(feature.hidden ? { hidden: true } : {}),
  })),
  mcpExtension,
];
```

```ts
// packages/coding-agent/src/extensions/feature-manifest.ts
// Type-only shape mirrored by scripts/check-features.mjs. The JSON file is authoritative.
export interface FeatureManifest {
  schemaVersion: 1;
  /** Must equal the directory name and the FeatureModule.id. */
  feature: string;
  title: string;
  status: "active" | "hidden";
  /** "reference" features must list every evaluated reference; "native" features explain why none applies. */
  origin: "reference" | "native";
  /** Required when origin is "native". */
  nativeRationale?: string;
  registration: {
    replaceable: boolean;
    hidden: boolean;
  };
  references: FeatureReference[];
  /** Repo-relative test paths; every path must exist. */
  tests: string[];
  /** Dotted settings paths owned by the feature, e.g. "features.task.maxConcurrent". */
  settings: string[];
  /** Custom entry types owned by the feature, e.g. "task.run". */
  sessionEntries: string[];
  /** Every tool the feature registers. */
  tools: FeatureToolDeclaration[];
  /** Slash commands the feature registers. */
  commands: string[];
  /** Job kinds the feature starts, e.g. "task.subagent". */
  jobs: string[];
}

export interface FeatureReference {
  repo: "senpi" | "oh-my-pi" | "pi";
  /** Full 40-hex commit. Must equal scripts/foundation/references.json, or set historical: true. */
  commit: string;
  /** Repo-relative paths read at that commit. */
  paths: string[];
  /**
   * `reuse-openzen` is a contract-plan category for changing an existing OpenZen
   * implementation; it does not appear in a feature manifest, which cites external repos.
   */
  decision: "reuse-reference" | "adapt-design" | "rewrite-from-design" | "reject";
  license: "MIT";
  /** What OpenZen changed or will change relative to the reference. Required for every non-reject row. */
  deviations: string[];
  /** For reuse-reference: the OpenZen file(s) that contain the adapted code. */
  adaptedPaths?: string[];
  /** For reuse-reference: the attribution line added to THIRD-PARTY-NOTICES.txt. */
  attribution?: string;
  /** Why this decision; required for reject and rewrite rows. */
  notes: string;
  /** A reference read at a commit that is no longer the pinned scan commit. */
  historical?: boolean;
}

export interface FeatureToolDeclaration {
  name: string;
  approval: "read" | "write" | "exec";
  target: "path" | "command" | "network" | "session" | "ui" | "subagent" | "none";
}
```

```json
// packages/coding-agent/src/<feature>/provenance.json (example shape)
{
  "schemaVersion": 1,
  "feature": "example",
  "title": "Example Feature",
  "status": "active",
  "origin": "reference",
  "registration": { "replaceable": false, "hidden": false },
  "references": [
    {
      "repo": "oh-my-pi",
      "commit": "8113bb7815e0196a30e170aa09e96325844c50c0",
      "paths": ["packages/coding-agent/src/task/types.ts"],
      "decision": "adapt-design",
      "license": "MIT",
      "deviations": ["Node job registry replaces Bun AsyncJobManager", "no SQLite, no JSX"],
      "notes": "Job lifecycle and cancellation semantics only."
    }
  ],
  "tests": ["packages/coding-agent/test/example/example.test.ts"],
  "settings": ["features.example.enabled"],
  "sessionEntries": ["example.state"],
  "tools": [{ "name": "example_tool", "approval": "read", "target": "path" }],
  "commands": [],
  "jobs": []
}
```

```json
// scripts/foundation/references.json
{
  "version": 1,
  "repositories": {
    "senpi": {
      "url": "https://github.com/code-yeongyu/senpi",
      "commit": "0ed4b06a232f555fa6689f95aee1dae32f7c2241",
      "license": "MIT"
    },
    "oh-my-pi": {
      "url": "https://github.com/can1357/oh-my-pi",
      "commit": "8113bb7815e0196a30e170aa09e96325844c50c0",
      "license": "MIT"
    },
    "pi": {
      "url": "https://github.com/earendil-works/pi",
      "commit": "b9aae35961ad04dac4eba04fd64e66678efe9d12",
      "license": "MIT"
    }
  }
}
```

#### Registration and directory rules

- Feature directory: `packages/coding-agent/src/<id>/`; `id` matches `^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`; reserved names: `bun`, `cli`, `core`, `extensions`, `experimental`, `modes`, `utils`, `migrations`, `main`, `index`, `package-manager-cli`, `rpc-entry`, `codemode`, `tool-search`, `mcp`.
- `index.ts` exports only the default factory (`export default function <name>(pi: ExtensionAPI): void`). It may re-export types for tests, but it must not perform side effects. Settings, session-entry, and job definitions live in sibling modules (`settings.ts`, `session.ts`, `jobs.ts`) and are imported by the central registries, not by the loader.
- Load order is the `featureModules` array order. `mcp` remains last in `builtInExtensions`; `tool-search` stays before it. A feature that registers tools must be listed before `mcp`.
- A feature may not register a tool, command, flag, or custom entry type owned by another feature; `check-features` rejects duplicate declarations across manifests.
- `UPSTREAM.md` remains the pi backport ledger only. It is no longer the place to record senpi/oh-my-pi feature references; `AGENTS.md` is updated to say feature references go in `provenance.json`.

#### Files to add or change

- Add: `src/extensions/feature-ids.ts` (pure id set), `src/extensions/feature-manifest.ts` (types), `src/<feature>/provenance.json` (each feature).
- Change: `src/extensions/index.ts` (FeatureModule, featureModules, builtInExtensions composition), `AGENTS.md` (provenance rule), `UPSTREAM.md` (scope clarification).
- Add: `scripts/check-features.mjs` (TypeScript-AST plus JSON; never imports `.ts` at runtime), `scripts/foundation/references.json`, `scripts/check-features.test.mjs`.
- Change: root `package.json` (`check:features`, add to `check`), `tsconfig` include if needed (feature dirs already under `src`).

#### Tests

- `scripts/check-features.test.mjs`: accepts a valid manifest; rejects a missing manifest for a registered feature; rejects a manifest without a registry entry; rejects a feature id that does not match its directory; rejects a reserved directory name; rejects a duplicate tool/command/session-entry/settings declaration across features; rejects a 39-character or non-hex commit; rejects a non-pinned commit without `historical: true`; rejects a `reuse-reference`/`adapt-design`/`rewrite-from-design` row without `deviations`; rejects a `reuse-reference` row without `adaptedPaths` and `attribution`; rejects a `reject` row without `notes`; rejects a test path that does not exist; rejects a declared settings path absent from `scripts/foundation/settings-keys.json`; rejects a declared custom entry absent from `scripts/foundation/feature-session-entries.json`; rejects a tool declaration with `approval:"read"|"write"` and `target:"none"`.
- `test/extensions/feature-registry.test.ts`: `featureModules` maps to `builtInExtensions` without changing existing infrastructure entries; every feature id resolves to `builtin:<id>`; registration order is preserved; a hidden feature is hidden but loadable; `FEATURE_IDS` and `featureModules` contain exactly the same ids.
- `test/suite/feature-harness.test.ts`: the harness loads one feature module by its registry entry and asserts that every tool in its manifest is registered and every settings/session-entry declaration resolves.

#### Compatibility and migration

- Existing infrastructure extensions keep their entries and order. The only registry change is that `builtInExtensions` is composed from `infrastructureExtensions` plus `featureModules`; the emitted `InlineExtension` objects are structurally identical.
- Features are additive. A feature can be disabled with the existing `disabledBuiltinExtensions` mechanism; no new selection setting is introduced.
- `UPSTREAM.md` existing rows and the pi base remain valid. New feature work must add a manifest; an implementation PR that lacks one fails `npm run check`.
- No generated schema or lockfile changes are required by this contract alone.

#### Risks

- Manifest drift between JSON and runtime registrations. Mitigated by `check-features` plus the feature harness assertion.
- Feature ordering regressions. Mitigated by a registry-order test and the rule that `mcp` stays last.
- Provenance becomes paperwork. Mitigated by requiring `deviations` for every non-reject reference and by the validator's path/commit checks.
- A feature id collides with an existing top-level module. Mitigated by the reserved-name list and the directory check.

---

### 3.2 Contract 2: Tool contract

#### Current OpenZen

- `ToolDefinition` is defined at `src/core/extensions/types.ts:641-760`; `ApprovalTier` at 567; `ApprovalDeclaration` at 570; `ApprovalTarget` at 585; `ApprovalTargetKind` at 593; `ToolInfo` at 2245; `ToolRenderContext` at 496; `ToolExposure` at 545.
- `wrapToolDefinition()` converts a `ToolDefinition` to an `AgentTool`, copying name/label/description/parameters/outputSchema/constrainedSampling/prepareArguments/executionMode and the approval metadata (`src/core/tools/tool-definition-wrapper.ts:55-78`). `createToolDefinitionFromAgentTool()` synthesizes a definition for SDK base-tool overrides (`:94-106`).
- The agent loop's `AgentTool.execute` takes four arguments (`toolCallId`, `params`, `signal`, `onUpdate`); the wrapper's optional fifth `ctx` is filled by `ctxFactory` (`src/core/tools/tool-definition-wrapper.ts:69-76`; baseline P2 `packages/agent/src/types.ts:478-500`). Core does not need to pass a context.
- `_refreshToolRegistry()` merges built-in, SDK override, extension, and custom definitions, wraps every registry tool with the approval gate, and keeps definitions as metadata (`src/core/agent-session.ts:3755-3852`).
- The built-in tool registry declares one approval tier and one target kind per core tool (`src/core/tools/builtin-tools.ts:20-47`). The foundation guard checks those two maps (`scripts/check-foundation.mjs:484-528`).

#### References

- oh-my-pi's `AgentTool` extends a lean `Tool` and adds runtime/UI fields (`O1:1216-1366`; `Tool` at `O12:1844-1880`). Its `execute` is `this`-bound and takes an optional sixth `AgentToolContext` (`O1:1187-1194`); the context is produced per call by the loop (`O1` `packages/agent/src/agent-loop.ts:3841-3865`). The context exposes only `addAdditionalContext()` and a speculative stream session (`O1:1172-1185`).
- oh-my-pi's extension `ToolDefinition` is leaner than its `AgentTool`: name, label, description, parameters, hidden/defaultInactive/loadMode/deferrable/readsSkillUris, approval/approvalCacheTargets, strict, MCP metadata, legacyName, shellEnv, sourcePath, execute (with `ExtensionContext`), `onSession`, renderCall/renderResult (`O2:1076-1152`).
- senpi's `ToolDefinition` is the richest: exposure/search metadata, prompt snippets/guidelines/full guidelines, kernel prelude, `permissionParser`, freeform, constrained sampling, renderShell, prepareArguments, outputSchema, namespace, annotations, workspaceEffect, defaultActive, prepareLoadout, executionMode, placement/runs/sessionBound/childModule/childJob/serverPinned, execute with `ExtensionToolContext`, renderers (`S2:1242-1397`).
- pi baseline `ToolDefinition` has the inherited core fields but no approval/target metadata (`P1:605`).
- The OpenZen contract already includes fields neither reference has: `reachesTools`, static `approval`/`target`, `formatApprovalDetails`, structured `approvalCacheTargets`, `approvalRestrictionPaths`, and `ToolInfo` source metadata. These are the product's approval and orchestration seams.

#### Field-by-field decision

Legend: **keep** = OpenZen field stays unchanged; **map** = reference behavior is expressed by an existing OpenZen field; **reject** = not adopted.

| Reference field | Source | Decision | OpenZen expression / reason |
|---|---|---|---|
| `name`, `description`, `parameters` | O12 `Tool`, S2 | keep | OpenZen has the same three. |
| `label` | O1 `AgentTool:1222` | keep | OpenZen has it. |
| `strict` | O12 `Tool:1849` | reject | OpenZen always validates the TypeBox schema; no per-tool strict toggle. |
| `deferLoading` | O12 `Tool:1851` | reject | Provider-specific Anthropic tool-addition behavior; not a foundation contract. |
| `customFormat`, `customWireName`, `native` | O12 `Tool:1859-1870` | reject | OpenAI/Anthropic wire special cases; no feature needs a native tool. `constrainedSampling` covers the supported provider constraint. |
| `examples` | O12 `Tool:1879` | reject | OpenZen's prompt builder does not render tool examples; promptSnippet/guidelines are the supported prompt surface. |
| `openArgStream` | O1 `AgentTool:1226` | reject | Streaming-argument receiver is an OMP loop feature; OpenZen's `tool_execution_update` covers progress. |
| `hidden` | O1 `AgentTool:1227`, O2:1086 | map | OMP's "excluded unless explicitly listed" maps to `defaultActive: false` with a declarable exposure, not to OpenZen's `exposure: "hidden"` (which is unreachable even when named). |
| `defaultInactive` | O2:1087-1089 | map | `defaultActive: false`; activation by `--tools`, `defaultTools`, or `setActiveTools()`. |
| `readsSkillUris` | O1 `AgentTool:1229` | reject | No `skill://` URI contract in OpenZen tools. |
| `deferrable` | O1 `AgentTool:1231` | reject | No deferred-action resolve tool in the foundation. |
| `loadMode` | O1 `AgentTool:1233` | map | `exposure` (`direct`, `model-only`, `codemode`, `deferred`, `hidden`) plus `prepareLoadout`. |
| `summary` | O1 `AgentTool:1235` | map | `promptSnippet` and `description`; no separate discovery index. |
| `delegationGuidance`, `servesToolCommandLine` | O1 `AgentTool:1240-1247` | reject | Same-name extension replacement and tool-command routing are OMP host features. |
| `docTopics` | O1 `AgentTool:1253` | reject | No `help://` topic surface. |
| `concurrency` | O1 `AgentTool:1260` | map | `executionMode: "sequential" \| "parallel"`; per-call function form rejected because it makes scheduling depend on raw args. |
| `speculation`, `speculation` policy | O1 `AgentTool:1266` | reject | Speculative execution is an OMP loop subsystem; not a foundation contract. |
| `lenientArgValidation` | O1 `AgentTool:1268` | reject | OpenZen validates every call; `prepareArguments` is the only pre-validation shim. |
| `interruptible`, `handlesToolInterrupt` | O1 `AgentTool:1280-1287` | reject | Requires agent-loop abort ownership. Job polling tools use bounded waits; steering lands at the next batch boundary. This is final for the foundation; no additional generic loop seam is promised. |
| `intent` | O1 `AgentTool:1295` | reject | No separate intent-tracing field; tool call args carry the intent. |
| `matcherDigest`, `matcherPaths`, `matcherEntries` | O1 `AgentTool:1304-1325` | reject | TTSR stream matching is not an OpenZen foundation feature. |
| `approval` | O1 `AgentTool:1328`, S2 `permissionParser` | keep + expand | OpenZen's static `ApprovalTier \| ApprovalDeclaration` and structured target hooks are the contract. OMP's `override: true` and `policy: "allow" \| "deny" \| "prompt"` subfields are rejected: user rules and the resolver's tool-deny path cover them, and a tool cannot force-prompt or self-allow. Dynamic per-call tier functions rejected (local-only, not serializable to remote descriptors; per-call targets cover the need). `permissionParser` rejected in favor of `approvalCacheTargets`. |
| `formatApprovalDetails` | O1 `AgentTool:1331` | keep | OpenZen returns one string; an OMP array is joined into newline-separated lines by the tool. |
| `approvalCacheTargets` | O1 `AgentTool:1338` | keep + expand | OpenZen returns structured `ApprovalTarget[]`, not OMP's string keys. |
| `bindApprovalTargets` | O1 `AgentTool:1345` | reject | Mutable per-call binding is hidden state; OpenZen re-derives targets before execution. |
| `approvalRestrictionPaths` | O1 `AgentTool:1352` | keep | OpenZen has it. |
| `execute` | O1 `AgentTool:1355`, S2 `1379` | keep | Five-argument OpenZen signature with `ExtensionToolContext`; wrapper supplies it. |
| `renderCall`, `renderResult` | O1 `AgentTool:1358-1365`, S2 `1388-1396` | keep | OpenZen's typed `ToolRenderContext` is richer than OMP's `(args, options, theme)`. |
| result fields (`providerMetadata`, `useless`, `noop`) | O1 `AgentToolResult:1093-1107` | reject | OpenZen's `AgentToolResult` keeps `content`, `details`, `structuredContent?`, `usage?`, `isError?`, `terminate?`; OMP's provider-metadata and compaction/loop signals are not part of the tool contract. |
| `mcpServerName`, `mcpToolName`, `mcpReadOnlyHint` | O2:1105-1110 | map | `namespace` and `annotations` carry the same information; OpenZen's trusted MCP tier is source-derived, not a tool field. |
| `legacyName` | O2:1111-1113 | reject | No tool-rename migration surface; a rename is a new policy key and a review decision. |
| `shellEnv` | O2:1114-1115 | reject | Interactive shell environment hooks are not a tool contract; tools use `ctx.exec`/the bash tool. |
| `sourcePath` | O2:1116-1117 | map | `RegisteredTool.sourceInfo` is the provenance field; it is not part of `ToolDefinition`. |
| `onSession` | O2:1127-1128 | reject | Session lifecycle belongs to `session_start`/`session_shutdown` handlers, not a per-tool callback. |
| `exposure` | S2:1259 | keep + normalize | OpenZen already uses `direct/model-only/codemode/deferred/hidden`; senpi's aliases `search`/`eval` are not adopted. |
| `searchText`, `searchKeywords`, `searchGroup`, `allowLazyActivation` | S2:1261-1270 | reject | OpenZen's `tool-search` indexes registered tools by name/description/namespace; adding a second search metadata model is not needed for the foundation. |
| `promptSnippet`, `promptGuidelines` | S2:1276-1282 | keep | OpenZen has both. |
| `fullPromptGuidelines` | S2:1287 | reject | No prompt-preset/full-sections concept. |
| `kernelPrelude` | S2:1289 | reject | Codemode kernel globals are a codemode-specific extension surface, not a foundation tool field. |
| `freeform` | S2:1299 | reject | No freeform tool wire format in the foundation. |
| `constrainedSampling`, `renderShell`, `prepareArguments`, `outputSchema` | S2:1301-1312 | keep | OpenZen has all four. |
| `namespace`, `annotations` | S2:1315-1318 | keep | OpenZen has both. |
| `workspaceEffect` | S2:1324 | reject | No tool barrier in OpenZen. |
| `defaultActive`, `prepareLoadout`, `executionMode` | S2:1331-1347 | keep | OpenZen has all three. |
| `placement`, `runs`, `sessionBound`, `childModule`, `childJob`, `serverPinned` | S2:1350-1376 | reject | Bun child-runtime / split-session placement; OpenZen is one Node process and has no tool child. |

**Rejected-field consumer audit.** A rejection is an intentional limit tied to the current target feature set, not a claim that no future feature may ever need it. Reopening one requires a contract review, not a private field on a single tool.

| Rejected field(s) | Target features that do not need it | Trigger to reopen |
|---|---|---|
| `interruptible`, `handlesToolInterrupt` | Task job waiting uses bounded polls; no target feature needs mid-call steering inside one long tool call. | A feature needs a single tool call to block past the batch boundary and remain steerable. |
| `openArgStream` | No target feature renders streamed tool arguments. | A feature needs argument-level streaming (for example an interactive patch preview). |
| `speculation` | No target feature pre-executes side effects. | Task/auto-parallel adds speculative launch with commit/discard. |
| `matcherDigest`, `matcherPaths`, `matcherEntries`, TTSR fields | No rules/TTSR target feature. | A rules or stream-matching feature is prioritized. |
| `searchText`, `searchKeywords`, `searchGroup`, `allowLazyActivation`, `loadMode` | The existing `tool-search` indexes name/description/namespace; no target feature needs BM25 metadata. | Tool discovery needs ranked search metadata. |
| `placement`, `runs`, `sessionBound`, `childModule`, `childJob`, `serverPinned` | Runtime boundary is one Node process; no split tool child. | Would require changing the fixed runtime boundary, which is not approved. |
| `deferrable` | No staged-action resolve tool in the target features. | Plan mode or a resolve/discard surface is added. |
| `docTopics` | No `help://` tool documentation surface. | A tool-documentation feature is prioritized. |
| `freeform`, `customFormat`, `customWireName`, `native` | No apply_patch or provider-native tool target. | A prioritized feature requires a freeform/native wire tool. |
| `permissionParser` | Structured approval targets cover the target features. | A tool needs multiple permission classes that targets cannot express. |
| `workspaceEffect` | No tool barrier. | A barrier/workspace-consistency feature is added. |
| `fullPromptGuidelines`, `kernelPrelude` | No prompt-preset or shared-kernel-global target. | Prompt presets or shared kernel globals are added. |
| `onSession`, `shellEnv`, `legacyName` | No target feature needs per-tool lifecycle, interactive shell env, or rename migration. | A provider/shell compatibility feature requires it. |
| `providerMetadata`, `useless`, `noop` result fields | No OMP compaction/provider-metadata subsystem. | OpenZen adopts those subsystems. |

#### Final interface

```ts
// packages/coding-agent/src/core/extensions/types.ts
export type ApprovalTier = "read" | "write" | "exec";

export interface ApprovalDeclaration {
  tier: ApprovalTier;
  reason?: string;
  policyKey?: string;
}

/** Extent of the checked resource. A grant covers exactly the target unit it was recorded for. */
export type ApprovalTargetScope = "file" | "folder" | "tree";

export type ApprovalTarget =
  | { kind: "path"; path: string; scope: ApprovalTargetScope }
  | { kind: "command"; command: string }
  | {
      kind: "network";
      /** Absolute URL. http(s) is required for origin/host scopes; fragments are dropped; userinfo is rejected. */
      url: string;
      /** HTTP method when the tool knows it. A method-specific grant never covers another method. */
      method?: string;
      /** Exact URL, scheme+host+port, or hostname. Non-http(s) URLs may only use "url". */
      scope: "url" | "origin" | "host";
    }
  | { kind: "session"; operation: "read"; customType: string }
  | { kind: "session"; operation: "name" }
  | { kind: "session"; operation: "label"; entryId: string }
  | { kind: "ui"; operation: "notify" | "prompt" }
  | {
      kind: "subagent";
      agent: string;
      /** sha256:<64 hex> of the task text. The gate never receives the task text. */
      taskDigest: string;
      scope: "task" | "agent";
    };

export type ApprovalTargetKind = ApprovalTarget["kind"] | "none";

export interface ToolDefinition<TParams extends TSchema = TSchema, TDetails = unknown, TState = any> {
  name: string;
  label: string;
  description: string;
  promptSnippet?: string;
  promptGuidelines?: string[];
  parameters: TParams;
  constrainedSampling?: false | ConstrainedSamplingConfig;
  renderShell?: "default" | "self";
  prepareArguments?: (args: unknown) => Static<TParams>;
  outputSchema?: TSchema;
  exposure?: ToolExposure;
  namespace?: ToolNamespace;
  reachesTools?: (input: Record<string, unknown>) => "all" | readonly string[];
  annotations?: ToolAnnotations;
  approval?: ApprovalTier | ApprovalDeclaration;
  target?: ApprovalTargetKind;
  formatApprovalDetails?(args: Static<TParams>): string;
  approvalCacheTargets?(args: Static<TParams>): readonly ApprovalTarget[] | undefined;
  approvalRestrictionPaths?(args: Static<TParams>): readonly string[] | undefined;
  defaultActive?: boolean;
  prepareLoadout?: (loadout: ToolLoadout) => ToolLoadoutChanges | undefined;
  executionMode?: ToolExecutionMode;
  execute(
    toolCallId: string,
    params: Static<TParams>,
    signal: AbortSignal | undefined,
    onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
    ctx: ExtensionToolContext,
  ): Promise<AgentToolResult<TDetails>>;
  renderCall?: (args: Static<TParams>, theme: Theme, context: ToolRenderContext<TState, Static<TParams>>) => Component;
  renderResult?: (
    result: AgentToolResult<TDetails>,
    options: ToolRenderResultOptions,
    theme: Theme,
    context: ToolRenderContext<TState, Static<TParams>>,
  ) => Component;
}
```

`ToolInfo` gains the declarative approval metadata so the feature harness and diagnostics can compare a manifest to the runtime registration without reaching into private registries:

```ts
export type ToolInfo = Pick<
  ToolDefinition,
  "name" | "description" | "parameters" | "promptGuidelines" | "reachesTools" | "approval" | "target"
> & {
  exposure: ToolExposure;
  namespace?: ToolNamespace;
  annotations?: ToolAnnotations;
  sourceInfo: SourceInfo;
};
```

`formatApprovalDetails`, `approvalCacheTargets`, and `approvalRestrictionPaths` stay off `ToolInfo` because they are local implementation hooks; only the serializable declaration is exposed. `ToolRenderContext` and `ToolRenderResultOptions` stay unchanged.

#### Agent loop and wrapper

- **Agent loop:** unchanged. OpenZen's `AgentTool.execute` remains four-argument. The wrapper's optional fifth parameter is a wrapper-local factory, not an agent-loop change (`src/core/tools/tool-definition-wrapper.ts:69-76`).
- **Wrapper:** unchanged structurally. `wrapToolDefinition()` keeps copying `approval`, `target`, `formatApprovalDetails`, `approvalCacheTargets`, and `approvalRestrictionPaths` (`src/core/tools/tool-definition-wrapper.ts:30-49,59-77`). `ApprovalToolMetadata` picks up the expanded `ApprovalTarget` type automatically.
- **Tool registry:** unchanged. The gate wraps every registry tool after built-in/SDK/extension merge (`src/core/agent-session.ts:3808-3822`). The new target kinds are handled inside the gate (contract 4), not by special-casing tools in `agent-session.ts`.
- **Feature trust:** contract 4 adds the one source-derived rule that lets a built-in feature tool's declared tier be authoritative. The tool contract itself still says extension declarations are hints; only source `builtin` tools registered by a built-in feature are trusted.

#### Files to add or change

- Change: `src/core/extensions/types.ts` (`ApprovalTarget`, `ApprovalTargetKind`; no new ToolDefinition fields).
- Change: `src/core/tools/tool-definition-wrapper.ts` only if TypeScript requires the expanded metadata type; the copy logic stays.
- No change: `packages/agent/src/types.ts`; no change to `src/core/agent-session.ts` tool assembly.
- Tests: `test/approval/approval-metadata.test.ts` (expanded targets survive wrapping), `test/extensions/tool-contract.test.ts` (every retained field is present; rejected fields are absent from the public type at compile time; `getAllTools()` exposes `approval`/`target`).

#### Compatibility and migration

- All changes are additive to the public `ToolDefinition` type; no existing field is removed or renamed.
- Existing built-in tool declarations keep `target: "path" | "command" | "none"`. The expanded `ApprovalTargetKind` does not change their runtime tier.
- Third-party extension tools remain `exec` regardless of a declared `approval` (the existing rule in `src/core/approval.ts:49-58`). Only built-in feature tools get the new trust path.
- `ToolInfo` gains `approval` and `target`; every existing field keeps its shape. `getAllTools()` remains additive for consumers.

#### Risks

- Rejecting OMP's `interruptible` may delay steering during a long poll. Mitigation: job waits are bounded and return partial state; no tool blocks indefinitely without honoring its abort signal.
- Rejecting dynamic approval functions may force a feature to declare a stricter static tier than necessary. Mitigation: per-call target derivation still narrows grants, and a tool can declare `write` with a path target rather than `exec`.
- Expanding `ApprovalTargetKind` without expanding the guard would let a read tool declare a target the gate cannot derive. Mitigation: contract 4 updates `deriveApprovalTargets` and `isApprovalTarget`; the foundation guard and feature manifest reject `read`/`write` with `none`.

---

### 3.3 Contract 3: Tool execution context and session facade

#### Current OpenZen

- `ExtensionContext` exposes `ui`, `mode`, `hasUI`, `cwd`, `sessionManager` (read-only), `modelRegistry`, `model`, `scopedModels`, `thinkingLevel`, `isIdle()`, `isProjectTrusted()`, `signal`, `abort()`, `hasPendingMessages()`, `shutdown()`, `getContextUsage()`, `compact()`, `getSystemPrompt()` (`src/core/extensions/types.ts:354-394`).
- `ExtensionToolContext` adds `tools` and `executeTool()` (`src/core/extensions/types.ts:412-424`). `ExtensionContextActions` binds the implementation (`:2339-2361`).
- `ExtensionRunner.createContext()` constructs the context with guarded getters; `createToolContext()` adds `tools` and `executeTool()` with the caller id (`src/core/extensions/runner.ts:896-1007`). `AgentSession._bindExtensionCore()` supplies every action (`src/core/agent-session.ts:3620-3752`), including `executeTool` (`:3727`) and callable tools (`:3728`).
- A feature tool currently cannot directly read settings from `ctx` (only `pi.getSettings()` on the API), cannot append a typed custom entry with a schema version, cannot set a label through the context, and has no job registry. `sessionManager` is read-only by design (`src/core/session-manager.ts:266-281`).
- `SettingsManager.getSettings()` returns a structured clone (`src/core/settings-manager.ts:772-774`); `SessionManager.appendCustomEntry()` and `appendLabelChange()` are the write points (`src/core/session-manager.ts:1526-1537,1677-1698`).

#### References

- senpi's `ExtensionContext` already exposes `agentDir`, `getCompactionSettings()`, `registerRunBackgroundJob?()`, `session` facts, and `offload?()` (`S2:604-854`). Its `ExtensionToolContext` adds `reportToolResult()`, `issuedByModel`, and `promptSurface` (`S2:929-963`). These are host-specific capabilities; only `agentDir` and a generic job seam are relevant to OpenZen.
- oh-my-pi's `ExtensionContext` exposes `getAsyncJobSnapshot()` and `cancelAsyncJob(id)` directly (`O2:854-871`), and its `AgentToolContext` is nearly empty because OMP tools receive the extension context through the wrapper (`O2:1076-1125`). It has no session facade for appending typed entries; extensions use the API plus a read-only session manager.
- OMP's job view functions are session-scoped (`O8` `session/async-job-views.ts:1-120`); its snapshot is read-only and owner-scoped. This supports a session-scoped registry exposed on the context rather than a process-global one.
- Neither reference has a typed custom-entry facade. senpi exposes `appendEntry(customType, data?, options?)` on the API (`S2` API; S8 `session-manager.ts:2690-2702`); oh-my-pi exposes `appendCustomEntry` on the session manager and `SourceInfo` on tools (`O7` `session-entries.ts:314-318`; `O2` `types.ts:1165`).

#### Decision

- **reuse-openzen** `ExtensionContext`/`ExtensionToolContext`: add four capabilities (`agentDir`, `settings`, `jobs`, `session`) to the existing context instead of introducing a parallel `FeatureContext`. The runner and `AgentSession` remain the only binding points.
- **adapt-design** oh-my-pi's session-scoped job read/cancel view (`O8` `session/async-job-views.ts:1-120`): expose a session-scoped job handle on the context, not a process-global manager.
- **rewrite-from-design** the session facade: a small `ExtensionSessionContext` groups typed entry reads/appends, labels, and the session name. It is OpenZen-native because neither reference supports schema-versioned custom entries or branch-isolated reads.
- Reject senpi's `offload`, `reportToolResult`, `issuedByModel`, `promptSurface`, and session-facts surface: they belong to the split-session/hand runtime or to a different tool-result pipeline. Reject OMP's `AgentToolContext.addAdditionalContext` and speculative stream session: OpenZen's model-visible result is the tool result, and hidden context injection is not a foundation capability. Reject OMP's process-global async job manager: OpenZen jobs are session-scoped.
- `settings` is a snapshot taken when the context is created, not a live getter. A tool call or event handler sees one stable settings view for its duration; `pi.getSettings()` remains the live clone for commands that need to re-read.

#### Final interfaces

```ts
// packages/coding-agent/src/core/extensions/types.ts
export interface ExtensionContext {
  ui: ExtensionUIContext;
  mode: ExtensionMode;
  hasUI: boolean;
  cwd: string;
  /** Session-scoped agent state directory (settings, sessions, audit, jobs). */
  agentDir: string;
  /** Effective settings snapshot for this handler/tool call. */
  settings: Settings;
  /** Session-scoped background work. */
  jobs: JobRegistry;
  /** Writable, typed session surface for feature state. */
  session: ExtensionSessionContext;
  sessionManager: ReadonlySessionManager;
  modelRegistry: ModelRegistry;
  model: Model<any> | undefined;
  scopedModels: readonly ScopedModel[];
  thinkingLevel?: ThinkingLevel;
  isIdle(): boolean;
  isProjectTrusted(): boolean;
  signal: AbortSignal | undefined;
  abort(): void;
  hasPendingMessages(): boolean;
  shutdown(): void;
  getContextUsage(): ContextUsage | undefined;
  compact(options?: CompactOptions): void;
  getSystemPrompt(): string;
}

export interface ExtensionToolContext extends ExtensionContext {
  readonly tools: readonly AgentTool[];
  executeTool(name: string, args: unknown, options?: ExecuteToolOptions): Promise<AgentToolCallOutcome>;
}

export interface ExtensionSessionContext {
  readonly id: string;
  readonly file: string | undefined;
  readonly cwd: string;
  getName(): string | undefined;
  setName(name: string | undefined): void;
  getLabel(entryId: string): string | undefined;
  setLabel(entryId: string, label: string | undefined): void;
  /** Active-branch entries of one feature type, oldest first. */
  entries<T>(definition: FeatureSessionEntry<T>, options?: { leafId?: string }): FeatureSessionReadResult<T>;
  /** Validate, append, and return the new entry id. Throws on invalid data. */
  append<T>(definition: FeatureSessionEntry<T>, data: T): string;
}
```

```ts
// packages/coding-agent/src/core/extensions/types.ts (actions)
export interface ExtensionContextActions {
  getModel: () => Model<any> | undefined;
  getScopedModels: () => readonly ScopedModel[];
  /** New: resolved for this session. */
  getAgentDir: () => string;
  /** New: one effective settings snapshot. */
  getSettings: () => Settings;
  /** New: session facade bound to the current session. */
  getSession: () => ExtensionSessionContext;
  /** New: session-scoped job registry. */
  getJobRegistry: () => JobRegistry;
  isIdle: () => boolean;
  isProjectTrusted: () => boolean;
  getSignal: () => AbortSignal | undefined;
  abort: () => void;
  hasPendingMessages: () => boolean;
  shutdown: () => void;
  getContextUsage: () => ContextUsage | undefined;
  compact: (options?: CompactOptions) => void;
  getSystemPrompt: () => string;
  getSystemPromptOptions?: () => BuildSystemPromptOptions;
  executeTool?: (callerId: string, name: string, args: unknown, options: ExecuteToolOptions) => Promise<AgentToolCallOutcome>;
  getCallableTools?: () => readonly AgentTool[];
}
```

`FeatureSessionEntry` and `FeatureSessionReadResult` are defined in contract 8. `JobRegistry` is defined in contract 7.

#### Binding points

1. `ExtensionRunner` gains four fields and defaults: `getAgentDirFn` returns `this.cwd`; `getSettingsFn` returns a frozen empty settings object; `getSessionFn` returns an unbound facade whose methods throw “extension session is not bound”; `getJobRegistryFn` returns `noOpJobRegistry`. The defaults keep hand-built test runners valid.
2. `ExtensionRunner.bindCore()` copies the four actions from `ExtensionContextActions` (`src/core/extensions/runner.ts:451-466`).
3. `ExtensionRunner.createContext()` adds:
   - `agentDir` and `settings` as eager values (settings from `getSettingsFn()` once),
   - `session` and `jobs` as guarded getters (`runner.assertActive()`), so a replaced session throws instead of returning a stale registry or facade.
   `createToolContext()` inherits them through `createContext()` (`src/core/extensions/runner.ts:980-1007`).
4. `AgentSession._bindExtensionCore()` supplies:
   - `getAgentDir: () => this._agentDir` (`src/core/agent-session.ts:568,581`),
   - `getSettings: () => this.settingsManager.getSettings()`,
   - `getSession: () => this._extensionSession` (a lazily created `ExtensionSessionContext` whose `setName` calls `this.setSessionName`, whose `setLabel` calls a new `this.setEntryLabel`, whose `entries`/`append` call contract 8 helpers, and whose `append` emits `entry_appended`),
   - `getJobRegistry: () => this._jobRegistry` (contract 7).
5. `AgentSession` disposal and session replacement invalidate the runner; the guarded getters make the old facade and job registry unreachable.

`ExtensionAPI` does not gain `jobs` or `session`: commands and event handlers already receive `ctx`; feature factories are pure and must not capture a context. `pi.getSettings()` stays as the live full-settings read for commands.

#### Files to add or change

- Change: `src/core/extensions/types.ts` (`ExtensionContext`, `ExtensionContextActions`, new `ExtensionSessionContext`).
- Change: `src/core/extensions/runner.ts` (fields, defaults, `bindCore`, `createContext`, `createToolContext`).
- Change: `src/core/agent-session.ts` (`_bindExtensionCore`, `_extensionSession`, `_jobRegistry`, `setEntryLabel`).
- Change: `test/suite/harness.ts` only if the runner default needs a settings value; hand-built `ExtensionContext` casts in existing tests do not need new fields because they are casts.
- Tests: `test/extensions/context-capabilities.test.ts` (agentDir/settings/session/jobs getters, stale-context throw after replace, settings snapshot stability), `test/extensions/session-facade.test.ts` (name/label/entry delegation and `entry_appended`).

#### Compatibility and migration

- Additive for extension consumers: `ctx` gains fields; no existing field is removed.
- Hand-built contexts and mocks that construct the full object (rather than casting) must add `agentDir`, `settings`, `jobs`, and `session`. The feature harness and `createTestUiContext` helpers are updated in the same change.
- `ctx.settings` is a clone. Mutating it does not write settings; feature settings writes go through contract 6's API.
- The facade is the only supported write path for feature custom entries and labels through a tool context; `ctx.sessionManager` stays read-only. Feature tools read session state through `ctx.session.entries`; raw `sessionManager` remains an existing extension read surface and is not authorized by a `session` approval target.

#### Risks

- Widening the event-handler context gives extensions more power (labels, name). Both operations are already available through `pi.setSessionName`/`pi.setLabel` on the API; the facade only makes them usable from tools with the correct session binding.
- A stale facade after session replacement could write to the wrong session. Mitigation: guarded getters call `assertActive()` and the `AgentSession` creates a new facade per session.
- A settings snapshot can be stale during a long tool call. Mitigation: approval mode is read live by the gate; feature settings that must react to changes re-read through `pi.getSettings()`.

### 3.4 Contract 4: Approval targets

#### Current OpenZen

- `ApprovalTarget` is `path` or `command`; `ApprovalTargetKind` is `path | command | none` (`src/core/extensions/types.ts:585-593`). `ToolDefinition.target` names the default derivation; `approvalCacheTargets`/`approvalRestrictionPaths` provide per-call hooks (`:694-716`).
- `resolveToolApprovalTier()` trusts only core built-in tools (path `builtin:<tool>`) and the trusted MCP extension; every other extension/SDK tool is `exec` regardless of its declaration (`src/core/approval.ts:49-58`). `getApprovalPolicyKey()` returns `builtin:<name>`, an MCP key, or `tool:<name>` (`:61-74`).
- `deriveApprovalTargets()` reads `args.path` for a `path` tool, `args.command` for a `command` tool, and otherwise uses the hooks; read/write tools with no target become `exec` (`src/core/approval.ts:99-134,349-370`).
- `ApprovalGate.prepare()` canonicalizes paths, computes `readBoundary: "workspace" | "restricted"`, applies restricted folders, and rejects a path it cannot resolve (`src/core/approval-wrapper.ts:302-417`). `authorizeInner()` resolves the decision, prompts, re-derives targets after the prompt, and compares them (`:509-677`).
- `resolveApproval()` takes `readBoundary` and orders: tool deny, user deny, setup failure, restricted folder, user prompt, grant, yolo, mode (`src/core/approval.ts:227-307`).
- `ApprovalGrantCache` is in-memory and capability-pinned: path grants for read/write, exact tool + argument hash for exec (`src/core/approval-cache.ts:1-129`). `AuditLog` records metadata and digests only (`src/core/audit.ts:1-132`).
- The foundation guard requires every built-in tool to have exactly one tier and one target, and rejects read/write tools with `target: "none"` (`scripts/check-foundation.mjs:484-528`; `src/core/tools/builtin-tools.ts:20-47`).

#### References

- senpi's permission system is an opencode-style policy engine: `Action = "allow" | "deny" | "ask"`, `Rule { permission, pattern, action }`, `Request { permission, patterns, always, originalPaths, metadata, tool }`, parser-derived requests per tool, last-match-wins rulesets, presets, and a persistent allow-only JSONL store (`S3` `types.ts:1-52`; `evaluate.ts:50-71`; `parsers.ts:257-315`; `storage.ts:33-76,106-139`). Its targets are arbitrary string patterns under a permission class; it has no structured target union, no session-metadata target, no UI target, and no subagent target. Non-interactive hosts always reject an `ask` (`S3` `non-interactive.ts:19-37`). This model is a full replacement for OpenZen's gate, with a different rule language, persistence format, and preset surface; adopting it would rewrite the approval foundation.
- oh-my-pi has the same three tiers (`read | write | exec`) and a per-tool `ToolApproval` that may be static or a function of args/context (`O1:1123-1166`). Its approval modes are `always-ask | always-ask-cached | write | yolo` (`O3` `approval.ts:37-52`); cached mode records string grant keys for paths and readable URLs, with path keys absolute/symlink-resolved/case-folded and URL targets classified public or private (`O3` `approval-cache.ts:19-22,115-120`; `approval-targets.ts:36-100`; `search-approval-targets.ts:22+`). Its persistent cache is SQLite (`O3` `approval-cache.ts:1-86`). It has no session-metadata or subagent target kind.
- oh-my-pi's Task tool declares `approval = "exec"` and formats its own approval details (`O9` `task/index.ts:712-735`), i.e. subagent spawning is an execution-tier decision, not a separate target kind. That confirms the tier choice below but not a target model.
- pi baseline has no approval metadata at all.

#### Decision

- **reuse-openzen** OpenZen's approval gate: keep the resolver order, the single wrapper at `_toolRegistry`, target re-derivation after a prompt, in-memory grants, and the audit format. Extend the target union, the boundary vocabulary, the grant cache, and the audit digest. This preserves the foundation's guarantees instead of replacing them.
- **reuse-reference** oh-my-pi's URL classifier: adapt the public/private host classification from `tools/approval-targets.ts:36-65` into `src/core/network-target.ts`, preserving its private IPv4/IPv6/intranet rules but using OpenZen types, error copy, and the canonicalizer. Use it to format/classify network targets; canonical URL keys and method-aware matching are OpenZen-native. Do not copy the surrounding string-key approval model. Reject `bindApprovalTargets`, dynamic `ToolApproval` functions, `always-ask-cached`, and the SQLite store; OpenZen keeps structured targets and session-only grants.
- **reject** senpi's permission-system port as a replacement. Its rule language, presets, JSONL approvals, and parser registry would become a second policy engine next to the approval gate. OpenZen keeps tiers and structured targets; a feature that needs finer granularity returns more targets from its hook.
- **adapt-design** oh-my-pi's Task approval choice: subagent spawning is `exec` (`O9` `task/index.ts:712-735`) with formatted details; OpenZen keeps the tier and adds a structured `subagent` target.
- Add `network`, `session`, `ui`, and `subagent` targets. Reject `job`/`clipboard`/`artifact` targets: background work is gated by the tool call that starts it (or by the subagent target), and clipboard is either a local UI interaction or an `exec` capability.

#### Target decisions

| Target | Decision | Why |
|---|---|---|
| `path` | keep | The only target that can be checked against the workspace and sensitive-path boundary. |
| `command` | keep | Exact-match command grants; never prefix matching. |
| `network` | add | Web/search/model-endpoint tools need a grant unit and an external boundary. `url`, `origin`, and `host` scopes let a tool choose the checked unit. |
| `session` (`read` own `customType`, `name`, `label`) | add, own metadata only | A read target may name only the registering feature's own `customType` (`<feature-id>.*`). User messages, another feature's entries, and untyped history are not readable through this target; a tool that needs them must use an `exec`-tier path and prompt. Name/label writes are durable user-visible state and use the `write` tier. |
| `ui` (`notify`, `prompt`) | add, auto-allow | UI interaction is the consent surface, not a machine resource. A read-tier UI tool is workspace-boundary and auto-allowed; the UI itself decides whether to ask. Do not prompt the user for permission to ask the user. |
| `subagent` | add | Spawning another agent is an execution-tier autonomy decision. The target records the agent and a task digest; an agent-scoped grant can cover future spawns of that agent. |
| `job` | reject | Starting a job runs through a tool call; the job's own tool calls are gated by `executeTool`. A separate job target would double-prompt. |
| `clipboard` | reject | Reading/writing the clipboard is either a local UI interaction (notify/prompt) or an `exec` capability when it can exfiltrate content. |
| `artifact` | reject | Artifacts are files; use `path`. |

#### Final interfaces

```ts
// packages/coding-agent/src/core/extensions/types.ts (final union used by ToolDefinition)
export type ApprovalTarget =
  | { kind: "path"; path: string; scope: "file" | "folder" | "tree" }
  | { kind: "command"; command: string }
  | {
      kind: "network";
      url: string;
      method?: string;
      scope: "url" | "origin" | "host";
    }
  | { kind: "session"; operation: "read"; customType: string }
  | { kind: "session"; operation: "name" }
  | { kind: "session"; operation: "label"; entryId: string }
  | { kind: "ui"; operation: "notify" | "prompt" }
  | { kind: "subagent"; agent: string; taskDigest: string; scope: "task" | "agent" };

export type ApprovalTargetKind = ApprovalTarget["kind"] | "none";

/** How far a read can reach. "external" covers network and subagent targets. */
export type ApprovalBoundary = "workspace" | "restricted" | "external";
```

```ts
// packages/coding-agent/src/core/approval.ts
export interface ResolveApprovalInput {
  tier: ApprovalTier;
  mode: ApprovalMode;
  policyKey: string;
  toolName: string;
  rules: ApprovalRules;
  restricted: boolean;
  granted: boolean;
  /** Replaces readBoundary. Rank: workspace < restricted < external. */
  boundary: ApprovalBoundary;
  setupFailure?: string;
  toolDeny?: boolean;
  approvalPromptAvailable: boolean;
}

/** A target after the gate resolved it. Paths and URLs are canonical. */
export type ResolvedApprovalTarget =
  | { kind: "path"; path: string; scope: "file" | "folder" | "tree" }
  | { kind: "command"; command: string }
  | { kind: "network"; url: string; method?: string; scope: "url" | "origin" | "host" }
  | { kind: "session"; operation: "read"; customType: string }
  | { kind: "session"; operation: "name" }
  | { kind: "session"; operation: "label"; entryId: string }
  | { kind: "ui"; operation: "notify" | "prompt" }
  | { kind: "subagent"; agent: string; taskDigest: string; scope: "task" | "agent" };

export interface DerivedApprovalTargets {
  targets: readonly ApprovalTarget[];
  restrictionPaths: readonly string[];
  derivable: boolean;
}

/** Injected feature-id check. Production uses FEATURE_IDS; tests pass a fixture set. */
export interface FeatureTrust {
  hasFeatureId(id: string): boolean;
}

export const DEFAULT_FEATURE_TRUST: FeatureTrust;

export function deriveApprovalTargets(
  definition: ToolDefinition,
  tier: ApprovalTier,
  args: unknown,
): DerivedApprovalTargets;

export function resolveToolApprovalTier(
  definition: ToolDefinition,
  sourceInfo: SourceInfo,
  featureTrust?: FeatureTrust,
): ApprovalTier;

export function getApprovalPolicyKey(
  definition: ToolDefinition,
  sourceInfo: SourceInfo,
  featureTrust?: FeatureTrust,
): string;

export function resolveToolApproval(
  definition: ToolDefinition,
  sourceInfo: SourceInfo,
  args: unknown,
  featureTrust?: FeatureTrust,
): ResolvedToolApproval;

/** Additive to the existing gate options. */
export interface ApprovalGateFeatureTrustOption {
  /** Defaults to DEFAULT_FEATURE_TRUST. Tests inject a fixture set. */
  featureTrust?: FeatureTrust;
}
```

```ts
// packages/coding-agent/src/core/approval-cache.ts (internal grant union)
type Grant =
  | { kind: "path"; capability: "read" | "write"; path: string; scope: "file" | "folder" | "tree" }
  | { kind: "exec"; toolName: string; argsKey: string }
  | {
      kind: "network";
      capability: "read" | "write";
      url: string;
      method?: string;
      scope: "url" | "origin" | "host";
    }
  | { kind: "session"; operation: "name" }
  | { kind: "session"; operation: "label"; entryId: string }
  | { kind: "subagent"; agent: string; taskDigest?: string; scope: "task" | "agent" };
```

`ApprovalTarget` is repeated here from 3.2 because contract 4 owns its runtime semantics; the two declarations must remain identical. `ResolvedToolApproval` keeps its current fields (`tier`, `declaredTier`, `policyKey`, `targets`, `restrictionPaths`, `targetDerivationFailed`); `targets` is `readonly ApprovalTarget[]`. `ApprovalPromptRequest`, `ApprovalPromptOptions`, `ApprovalChoice`, `ApprovalOutcome`, and `ApprovalAuditEntry` keep their current public fields; the new target kinds affect `details`, target digests, and grants, not the prompt or audit record shape.

#### Resolver and gate changes

1. **Default target derivation** (`deriveApprovalTargets`):
   - `target: "path"` still reads `args.path` as a file target.
   - `target: "command"` still reads `args.command`.
   - `target: "network"` reads a string `args.url` and an optional string `args.method`, with `scope: "url"`.
   - `target: "subagent"` reads a string `args.agent` and a string `args.task`; the digest is `sha256:<hex>` of the UTF-8 task text, `scope: "task"`.
   - `target: "session"` and `target: "ui"` have no default; the tool must provide `approvalCacheTargets`.
   - Hook targets are filtered by an expanded `isApprovalTarget`. A hook that throws or returns only invalid targets makes a read/write call non-derivable and therefore `exec`; it never falls back to a wildcard.
2. **Target canonicalization** (`ApprovalGate.prepare`):
   - Paths: unchanged, through `PathBoundary`.
   - Commands: unchanged, exact string.
   - Network: parse with `new URL`; require an absolute URL; reject `username`/`password`; drop the fragment; lowercase the hostname; keep the path and query (query may contain a resource id; the audit hashes the URL). `origin` and `host` scopes require `http:` or `https:`; other schemes must use `scope: "url"`. An unresolvable URL denies with `permission_denied` source `safety`.
   - Session: a `read` target must have a `customType` that starts with `${feature-id}.`, where the feature id is the `builtin:<id>` path of the registering feature; `core.*`, another feature's prefix, and a tool without a builtin feature source are denied `safety`. `name` has no additional fields; `label` requires a non-empty `entryId`. UI/subagent: validate shape; the subagent digest must match `^sha256:[0-9a-f]{64}$`; otherwise deny `safety`.
   - `restrictionPaths` remain path strings and are canonicalized through the boundary.
   - Path targets are canonicalized only when the call `needsPaths` (`tier !== "exec"`), as today. Network, session, ui, and subagent targets are normalized for every tier because audit, target equality, and grants use them even on an exec call.
3. **Boundary classification**:
   - Start at `workspace`.
   - A path target outside the workspace or inside a sensitive path raises to `restricted`.
   - A network or subagent target raises to `external`.
   - A command target does not change the boundary; command tools are `exec`.
   - `session` targets stay `workspace`; a `read` is allowed only for the feature's own metadata after the prefix check. `ui` targets stay `workspace`.
   - The most restrictive boundary wins. `external > restricted > workspace`.
   - Restricted folders still apply only to path targets (`restrictedHit`).
4. **Resolver** (`resolveApproval`):
   - The setup-failure allowance becomes `tier === "read" && boundary === "workspace"`.
   - Read: workspace allows; restricted/external prompts (or denies without UI).
   - Write: `always-ask` prompts; `write`/`yolo` allow for workspace and restricted paths. A write-tier call with `boundary === "external"` prompts in every non-yolo mode: `write` mode is a file-write allowance, not an external-mutation allowance. A session grant can cover a network write after one prompt.
   - Exec: prompts except `yolo`.
   - Grants are checked before the mode ceiling, unchanged.
5. **Post-prompt re-derivation** (`authorizeInner`):
   - `sameTargets()` compares kind-specific fields: path scope + path equality; command exact; network scope + method + canonical URL; session operation + `customType` (read) + `entryId` (label); ui operation; subagent scope + agent + digest.
   - A change in any field denies with `permission_denied` source `safety`, before the tool executes.
6. **Grant cache**:
   - A session grant is stored only when the prompt offers `remember` and either the argument key exists or the call has grantable targets.
   - Path and exec behavior is unchanged, with one precision: an exec call with non-subagent targets stores the exact tool+argsKey grant; a pure subagent exec call stores agent/task target grants. A network target on an exec tool is covered only by the exact argsKey, never by a host grant.
   - Network: a `url` grant covers only the same canonical URL; an `origin` grant covers targets on the same scheme+host+port; a `host` grant covers all targets on the same hostname. A grant with a method covers only that method; a grant without a method covers any method (the tool approved a method-less target). A grant never crosses schemes for `origin`/`host` matching because both are canonicalized first. Network grants use the same capability rule as path grants: a `write` grant covers a `read` target, never the reverse.
   - Session: a `name` grant covers only the name operation. A `label` grant covers only the exact `entryId` it was recorded for. `session.read` is never granted; it is either the feature's own metadata (auto-allowed) or denied.
   - Subagent: an `agent` grant covers any task for that agent; a `task` grant covers only the same agent + digest; a task grant never covers an agent-scoped target.
   - `ui` targets are not stored and do not block a mixed-call grant; a call whose only target is `ui` is auto-allowed by boundary anyway.
   - `matches()` returns false when a non-exec call has no grantable targets after ignoring `ui`.
7. **Audit digest** (`digestApprovalTargets`): add sorted descriptors:
   - `network:${scope}:${method ?? ""}:${url}`
   - `session:${operation}:${customType ?? ""}:${entryId ?? ""}`
   - `ui:${operation}`
   - `subagent:${scope}:${agent}:${taskDigest}`
   Path and command descriptors stay `path:${scope}:${path}` and `command:${command}`. No raw URL, path, or command is written; only the digest.
8. **Feature trust** (`resolveToolApprovalTier`): after the core built-in and MCP checks, add:
   ```ts
   import { FEATURE_IDS } from "../extensions/feature-ids.ts";

   function featureIdOf(sourceInfo: SourceInfo, trust: FeatureTrust): string | undefined {
     if (sourceInfo.source !== "builtin" || !sourceInfo.path.startsWith("builtin:")) return undefined;
     const id = sourceInfo.path.slice("builtin:".length);
     return trust.hasFeatureId(id) ? id : undefined;
   }
   ```
   `DEFAULT_FEATURE_TRUST` is `{ hasFeatureId: (id) => FEATURE_IDS.has(id) }`. `ApprovalGateOptions.featureTrust` overrides it; `resolveToolApprovalTier`/`resolveToolApproval`/`getApprovalPolicyKey` take the same optional trust. A tool is a trusted feature tool only when `featureIdOf` returns an id. The effective tier is then the declared `approval` tier, or `exec` when omitted. Read/write still require a derivable target; otherwise `resolveToolApproval` raises to `exec`. A third-party extension remains `exec`; a builtin infrastructure extension (`codemode`, `tool-search`, `llama`) is not in the production `FEATURE_IDS` and also remains `exec`; MCP keeps its separate `write` rule. Tests pass a fixture `FeatureTrust` instead of mocking the module. The policy key for a trusted feature tool is `feature:<feature-id>/<tool-name>` (derived from the builtin path and the definition name), so user rules can target it and it cannot collide with `builtin:*` or `tool:*` keys.
9. **Foundation guard**:
   - `checkToolTargets` accepts `path | command | network | session | ui | subagent | none` and still rejects a read/write tool with `none`.
   - `BUILTIN_TOOL_APPROVALS`/`BUILTIN_TOOL_TARGETS` stay unchanged.
   - Feature tool declarations are validated by `check-features` from the manifest (`FeatureToolDeclaration`), including no duplicate tool names and no read/write `none`.
   - The feature harness asserts that every declared tool is registered at runtime and its definition's `approval`/`target` match the manifest.

#### Test matrix

| # | Call | Tier / mode / boundary | Grant | Expected |
|---|---|---|---|---|
| 1 | path read inside workspace | read / any / workspace | none | allow, source mode |
| 2 | path read outside workspace | read / always-ask / restricted | none | prompt, then allow once/session |
| 3 | path write | write / always-ask / workspace | none | prompt |
| 4 | path write | write / write / workspace | none | allow, source mode |
| 5 | command | exec / write / workspace | none | prompt |
| 6 | network GET public host | read / always-ask / external | none | prompt |
| 6b | network GET private/intranet host | read / always-ask / external | none | prompt; adapted classifier reports private |
| 7 | network GET public host | read / always-ask / external | host grant | allow, source grant |
| 8 | network POST same host | read / always-ask / external | GET host grant | prompt (method mismatch) |
| 9 | network POST same host | write / write / external | none | prompt (external mutation; write mode allows file writes only) |
| 10 | network malformed URL | read / any / external | none | deny, source safety |
| 11 | network URL with userinfo | read / any / external | none | deny, source safety |
| 12 | session read own `customType` | read / any / workspace | none | allow |
| 12b | session read another feature's `customType` | read / any / workspace | none | deny, source safety |
| 12c | session read a user message / `core.job` | read / any / workspace | none | deny, source safety |
| 13 | session name write | write / always-ask / workspace | none | prompt |
| 14 | session name write | write / write / workspace | none | allow |
| 15 | session label write | write / always-ask / workspace | label grant for another entry | prompt |
| 15b | session label write same entry | write / always-ask / workspace | label grant for that entry | allow, source grant |
| 16 | ui prompt | read / any / workspace | none | allow, no prompt |
| 17 | subagent spawn | exec / write / external | none | prompt |
| 18 | subagent same agent, different task | exec / write / external | agent grant | allow |
| 19 | subagent same agent, different task | exec / write / external | task grant | prompt (digest mismatch) |
| 20 | mixed path-inside + network read | read / always-ask / external | none | prompt |
| 21 | setup failure + path read inside | read / any / workspace | none | allow, source default |
| 22 | setup failure + network read | read / any / external | none | deny, source setup |
| 23 | approved target changes before execution | any | any | deny, source safety |
| 24 | third-party extension declares read + path | read / write / workspace | none | exec, prompt |
| 24b | builtin infrastructure (`codemode`/`tool-search`/`llama`) declares read + path | read / write / workspace | none | exec, prompt (fixture trust excludes it) |
| 25 | built-in feature declares read + path | read / write / workspace | none | allow, source mode (fixture trust contains the feature id) |
| 25b | built-in feature declares read + path, trust set excludes it | read / write / workspace | none | exec, prompt |
| 26 | built-in feature declares read + no target | read / write / workspace | none | exec, prompt |
| 27 | read grant then write call on same path | write / write / workspace | read path grant | prompt (capability mismatch) |
| 28 | Windows path case variants | read / always-ask / restricted | file grant | grant matches only the canonical path |
| 29 | exec network tool, same URL | exec / write / external | exact argsKey grant | allow only for the same tool + args |
| 30 | exec network tool, same host, different URL | exec / write / external | exact argsKey grant from another call | prompt |
| 31 | built-in feature tool policy key | any | user rule on `feature:task/task` | resolves against that key, not `tool:task` |

Tests live in `test/approval/approval-resolver.test.ts`, `approval-grants.test.ts`, `approval-wrapper.test.ts`, `approval-metadata.test.ts`, `audit.test.ts`, `bypass-matrix.test.ts`, plus new `test/approval/approval-network.test.ts`, `test/approval/approval-session-subagent.test.ts`, and `test/approval/feature-trust.test.ts`. Feature-trust tests pass an explicit `FeatureTrust` (`{ hasFeatureId: (id) => id === "task" }`) to the resolver/gate; they do not mock `FEATURE_IDS` or any module.

#### Files to add or change

- Change: `src/core/extensions/types.ts` (target union, kind, boundary).
- Change: `src/core/approval.ts` (derive, validate, tier trust, resolver input).
- Change: `src/core/approval-wrapper.ts` (prepare/canonicalize/boundary/sameTargets/grants).
- Change: `src/core/approval-cache.ts` (grant union and matching).
- Change: `src/core/audit.ts` (digest descriptors).
- Change: `scripts/check-foundation.mjs` (allowed target kinds).
- Add: `src/core/network-target.ts` (canonical URL + public/private classification), or keep helpers inside `approval.ts`; choose a separate file because both the gate and feature tools need the canonicalizer. No new dependency.
- Tests as above; fixtures for URL hosts and Windows case paths.

#### Compatibility and migration

- Existing path/command calls keep their decisions and grant behavior. The resolver's `readBoundary` field is renamed to `boundary`; internal tests and any hand-built `ResolveApprovalInput` update.
- Built-in core tool tiers/targets do not change. MCP tools stay `write`. SDK/third-party extension tools stay `exec`.
- Built-in feature tools gain source-derived trust. This is a deliberate expansion for first-party code; a regression test proves a non-builtin source is still `exec`.
- Grants remain session-only; there is no persistent approval file and no new setting. OMP's `always-ask-cached` mode is not added.
- Audit records keep the same fields; only the digest input grows. Existing audit files remain readable.

#### Risks

- Feature trust could lower a first-party tool that should stay `exec`. Mitigation: a tool with no derivable target is still raised to `exec`; the manifest and guard reject read/write `none`; the feature harness checks the runtime definition; trust is restricted to `FEATURE_IDS`, so infrastructure builtins and third-party extensions stay `exec`.
- Network grants can overreach if `host` scope is used for a multi-tenant host. Mitigation: `host` is the tool author's explicit choice; the prompt shows the formatted host; `url` is the default derivation. Session-only grants limit lifetime.
- URL canonicalization differences across Node versions and Windows. Mitigation: one canonicalizer, tests for default ports, case, fragments, userinfo, IPv6, and non-http schemes.
- A subagent grant authorizes future arbitrary tasks for that agent. Mitigation: `agent` scope is opt-in; the default derivation is `task` scope with a digest; the prompt reason names the agent.
- Re-derivation cost for network/subagent targets. Mitigation: canonicalization is synchronous and bounded; the gate already serializes authorization to preserve call order.
- The raw `ctx.sessionManager` is still readable by extension code. That is an existing read-only extension surface, not something the `session` target authorizes; feature tools must use `ctx.session.entries`. Removing or narrowing raw session reads is a separate contract change, not silently permitted by this target.

---

### 3.5 Contract 5: UI primitives (`form`) and panels

#### Current OpenZen

- `ExtensionUIContext` has `select`, `confirm`, `input`, `notify`, `editor`, `custom`, widget/footer/header/title setters, terminal input, status, theme, and tool-expansion methods (`src/core/extensions/types.ts:172-329`). `ExtensionUIDialogOptions` has `signal`, `timeout`, `blockedKind` (`:119-129`). `UIPromptKind` is `select | confirm | input | editor | custom` (`:1134`).
- TUI implements the dialogs with `ExtensionSelectorComponent`, `ExtensionInputComponent`, and `ExtensionEditorComponent`, pushed onto a dialog stack (`src/modes/interactive/interactive-mode.ts:2853-2910,2913-3056`; components under `src/modes/interactive/components/`).
- RPC implements `select`/`confirm`/`input`/`editor` over `extension_ui_request`/`extension_ui_response` (`src/modes/rpc/rpc-types.ts:266-311`; `src/modes/rpc/rpc-mode.ts:128-220`). Approval prompts use the same select channel but require an explicit `set_approval_support` declaration (`rpc-mode.ts:128,549-556`).
- Print/json modes have no UI context; the runner uses `noOpUIContext`, whose dialogs return `undefined`/`false` (`src/core/extensions/runner.ts:332-361`). `hasUI` is false for `noOpUIContext` (`:633-635`).
- Tool rendering is already a contract: `ToolDefinition.renderCall/renderResult` return a `Component` with a typed `ToolRenderContext` (`src/core/extensions/types.ts:750-759`). Widgets are hosted by `WidgetHost` (`src/modes/interactive/presentation/shell/widget-host.ts:1-75`) and `ctx.ui.setWidget` (`src/core/extensions/types.ts:210-216`).

#### References

- senpi has no `form`; it has an optional `question(request)` on `ExtensionUIContext` for a multi-question prompt (`S2:248-319`). `QuestionRequest` carries `requestId`, a list of questions with `id/header/question/options/multiSelect`, `waitForAnswer`, `timeoutMs`, and `required`; `QuestionResponse` is a status enum (`answered`, `comment-submitted`, `timed_out`, `cancelled`, `orphaned-after-restart`, `unavailable`), `answers` by question id, a `comment`, `unanswered`, and `cancelOrigin` (`S2:248-280`). Ask-user has an idle-reset deadline with a hard cap (30 min default, 1-120 min clamp) and returns `unavailable` in print/json, when no UI exists, or for a subagent (`S4` `ask-user/tool.ts:337,353-365`; `pending.ts:23,187`). This is the closest structured model, but it is question-shaped (options only), not a general field form.
- oh-my-pi has optional `formDialog(html)` and `declinableFormDialog(html)` (`O2:426-435`). It parses an HTML `<form>` into `ChoiceField`/`TextField`/`SwipeCard` (`O4` `parse.ts:13-105`), validates required/min/max/pattern/email/url (`O4` `data.ts:95-127`), collects hidden inputs and defaults (`:130-145`), and returns `{data, notes?, timedOut?}` (`O2:198-207`). The interactive model submits entered values even when rules flag them ("flagged, never blocking"), and timeout submits current data (`O4` `ui/forms/html-form/model.ts:613-635`). `askDialog` is a separate structured question surface with options/multi/recommended and per-question timeout answers (`O5` `ask-dialog.ts:5-60`; `ui/overlays/panels/ask-dialog.tsx:583-634`). Form support is optional; the noop context omits it (oh-my-pi @8113bb78 `packages/coding-agent/src/extensibility/extensions/noop-ui-context.ts:9-39`).
- oh-my-pi's tool cards use a `ToolPresenter`/`ToolView` contract inside its JSX UI (`O6` `ui/tools/contract.ts:59-125`). Extension renderers still return arbitrary nodes or row objects (`O2:1139-1151`), not that contract.
- pi baseline has select/confirm/input/editor only (`P3:169-350`).

#### Decision

- **reuse-reference** oh-my-pi's `fieldError` validation predicates from `tools/html-form/data.ts:95-127` (required, numeric min/max, length, email, URL, anchored pattern), adapted to OpenZen's `ExtensionFormField` union, error copy, and tests; attribution goes in `THIRD-PARTY-NOTICES.txt`.
- **adapt-design** senpi's structured question/response concepts and status handling, and oh-my-pi's idle-reset timeout. Write an OpenZen `form` with a field union, not a question-list-only API and not HTML.
- **rewrite-from-design** the TUI form component and the RPC form bridge. OpenZen uses its own `Container`/`Text`/`Input`/`Editor` primitives; no JSX, no HTML parser, no image notes, no swipe cards.
- **reject** oh-my-pi's HTML form (`formDialog`) as the OpenZen contract. It requires an HTML parser, an HTML renderer, browser-like validation, notes/images, and JSX; it is also optional and silently missing in headless hosts. OpenZen needs a small structured request that every mode can answer or explicitly declare unavailable.
- Make `form` **required** on `ExtensionUIContext`. A host that cannot draw a form returns `{status:"unavailable"}`; it does not omit the method. This is the one-step rule: optional methods hide capability differences and force every caller to feature-detect.
- **No new tool-card/panel contract.** `ToolDefinition.renderCall/renderResult` returning a `Component`, plus `ctx.ui.setWidget` and `WidgetHost`, is sufficient. OMP's `ToolPresenter` is tied to its JSX/theme runtime and is not adopted. A feature panel is a `Component` factory passed to `setWidget`; a tool card is a renderer. The only fix is a test that the widget placement mapping (`aboveEditor`/`belowEditor` in the extension API, `aboveComposer`/`belowComposer` in `WidgetHost`) stays correct.

#### Final interfaces

```ts
// packages/coding-agent/src/core/extensions/types.ts
export interface ExtensionFormOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

export type ExtensionFormField =
  | {
      kind: "text";
      id: string;
      label: string;
      description?: string;
      placeholder?: string;
      defaultValue?: string;
      required?: boolean;
      secret?: boolean;
      multiline?: boolean;
      minLength?: number;
      maxLength?: number;
      /** Anchored, like HTML pattern. Invalid patterns are rejected when the form is created. */
      pattern?: string;
    }
  | {
      kind: "number";
      id: string;
      label: string;
      description?: string;
      defaultValue?: number;
      required?: boolean;
      min?: number;
      max?: number;
      integer?: boolean;
    }
  | {
      kind: "select";
      id: string;
      label: string;
      description?: string;
      options: readonly ExtensionFormOption[];
      multiple?: boolean;
      required?: boolean;
      defaultValue?: string | readonly string[];
    }
  | {
      kind: "confirm";
      id: string;
      label: string;
      description?: string;
      defaultValue?: boolean;
    };

export interface ExtensionFormRequest {
  title: string;
  description?: string;
  fields: readonly ExtensionFormField[];
  submitLabel?: string;
  cancelLabel?: string;
}

export type ExtensionFormValue = string | number | boolean | string[];
export type ExtensionFormValues = Readonly<Record<string, ExtensionFormValue>>;

export type ExtensionFormResult =
  | { status: "submitted"; values: ExtensionFormValues; timedOut: boolean }
  | { status: "cancelled"; reason: "user" | "abort" | "timeout" }
  | { status: "unavailable"; reason: "headless" | "host_unsupported" };

export interface ExtensionFormOptions extends ExtensionUIDialogOptions {
  /** What a timeout does. Default: "cancel". */
  timeoutAction?: "submit" | "cancel";
}

export interface ExtensionUIContext {
  // ... existing methods unchanged
  form(request: ExtensionFormRequest, opts?: ExtensionFormOptions): Promise<ExtensionFormResult>;
}

export type UIPromptKind = "select" | "confirm" | "input" | "editor" | "form" | "custom";
```

#### Semantics

- **Field values.** A submitted result contains one entry per field whose effective value is defined:
  - text/editor: always a string, including `""`;
  - number: included only when non-empty;
  - confirm: always a boolean;
  - select single: included only when a choice is made; multiple: always an array, possibly empty.
  Defaults count as values.
- **Validation.** The host validates before submit:
  - required text must be non-empty after trim; required number must be present; required select must have a choice; confirm is always valid.
  - number: finite, `min`/`max`, `integer`.
  - text: `minLength`/`maxLength`, anchored `pattern` with the `v` flag; an invalid `pattern` rejects the returned promise before a dialog is shown (programmer error).
  - select: options must be non-empty, values unique, defaults in the option set.
  - Duplicate field ids, an empty id, or an empty field list reject the returned promise before a dialog is shown.
  An invalid submission keeps the dialog open and shows field errors; it does not resolve `form()`.
- **Timeout.** `opts.timeout` starts when the dialog is shown; any user edit resets the countdown. Default `timeoutAction` is `"cancel"`, which resolves `{status:"cancelled", reason:"timeout"}`. With `"submit"`, the host submits current values only when every required field is valid and `timedOut: true`; otherwise it cancels with reason `"timeout"`. There is no implicit default timeout when `timeout` is absent.
- **Abort.** `opts.signal` resolves `{status:"cancelled", reason:"abort"}` and closes the dialog. A user cancel resolves `cancelled/user`.
- **Headless.**
  - TUI (`mode: "tui"`): always available.
  - RPC (`mode: "rpc"`): available only after the client sends `set_ui_support { forms: true }`; otherwise `{status:"unavailable", reason:"host_unsupported"}`. The RPC request includes `method: "form"`, the serializable `form` request, `timeout`, and `timeoutAction`; the response includes a `formResult`.
  - Print/json (`mode: "print" | "json"`): `{status:"unavailable", reason:"headless"}` immediately.
  - `hasUI` remains true in RPC; `form` availability is a separate capability, like approval.
- **UI prompt events.** `form` is wrapped by `ExtensionRunner.withUIPrompt("form", request.title, ...)`, so `ui_prompt_start`/`ui_prompt_end` fire with `kind: "form"`. `blockedKind` defaults to `"question"`.
- **Secrets.** `secret` text fields are masked in the TUI; the RPC client is responsible for masking. Values are returned to the caller and must not be echoed in tool results or audit records.
- **Panels.** A feature panel uses `ctx.ui.setWidget(key, (tui, theme) => component, { placement })`. A tool card uses `renderCall`/`renderResult`. No new base class.

#### Binding points

- `ExtensionRunner.noOpUIContext.form` returns `{status:"unavailable", reason:"headless"}` (`src/core/extensions/runner.ts:332-361`).
- `ExtensionRunner.wrapUIPromptContext` wraps `form` like the other dialogs (`:582-591`).
- TUI `createExtensionUIContext()` adds `form: (request, opts) => this.showExtensionForm(request, opts)` (`src/modes/interactive/interactive-mode.ts:2853-2910`); `showExtensionForm` pushes a new `ExtensionFormComponent` on the existing dialog stack.
- RPC `createExtensionUIContext()` adds `form` using a new `RpcUiCapability` (`src/modes/rpc/rpc-mode.ts:128-220`); `runRpcMode` handles `set_ui_support` next to `set_approval_support` (`:549-556`) and routes `extension_ui_response.formResult` to the pending request.
- `test/suite/harness.ts` `createTestUiContext()` adds a scripted `form`; `HarnessOptions` may accept `formResponses`.

#### RPC protocol additions

```ts
// src/modes/rpc/rpc-types.ts
export type RpcCommand =
  // ... existing
  | { id?: string; type: "set_ui_support"; forms?: boolean };

export type RpcResponse =
  // ... existing
  | { id?: string; type: "response"; command: "set_ui_support"; success: true; data: { forms: boolean } };

export type RpcExtensionUIRequest =
  // ... existing
  | {
      type: "extension_ui_request";
      id: string;
      method: "form";
      form: ExtensionFormRequest;
      timeout?: number;
      timeoutAction?: "submit" | "cancel";
    };

export type RpcExtensionUIResponse =
  // ... existing
  | { type: "extension_ui_response"; id: string; formResult: ExtensionFormResult };
```

`RpcSessionState` gains `uiFormAvailable: boolean`. The RPC host enforces the timeout as a backstop; the client should draw the countdown. A host timeout resolves `cancelled/timeout` unless `timeoutAction: "submit"` and the current values are valid; the host cannot know the client's current values after a disconnect, so a disconnected/timeout form cancels.

#### Files to add or change

- Change: `src/core/extensions/types.ts` (form types, UI method, UIPromptKind).
- Change: `src/core/extensions/runner.ts` (noOp and wrap).
- Add: `src/modes/interactive/components/extension-form.ts`; change `components/index.ts`.
- Change: `src/modes/interactive/interactive-mode.ts` (`showExtensionForm`, dialog stack).
- Change: `src/modes/rpc/rpc-types.ts`, `src/modes/rpc/rpc-mode.ts`.
- Change: `test/suite/harness.ts`, `test/utilities.ts` if needed.
- Tests: `test/extension-form.test.ts` (request validation, values, timeout, abort), `test/interactive-mode-extension-dialogs.test.ts` (form push/remove, focus, Esc, Tab, validation, countdown), `test/rpc-form.test.ts` (capability, request/response, timeout, cancel, headless), `test/widget-host-placement.test.ts` (placement mapping).

#### Compatibility and migration

- `form` is a new required method on the host-side `ExtensionUIContext`. Extension consumers compile unchanged; host implementations (`noOpUIContext`, TUI, RPC, test contexts) are updated in the same change. No `CURRENT_EXTENSION_API_VERSION` bump is required because no existing extension-facing signature changes.
- RPC clients that do not send `set_ui_support` see `host_unsupported`; they are not disconnected. This is the same opt-in pattern as approval.
- Print/json behavior is explicit: `unavailable/headless`, never a hang.
- Tool-card and widget behavior is unchanged; the only new test is the placement mapping.

#### Risks

- A multi-field form is a substantial TUI component (focus, IME, width, validation, countdown). Mitigation: build it on existing `Input`, `Editor`, `Text`, `Container`, `CountdownTimer`, and keep the first field set to text/number/select/confirm; no images, notes, or swipe cards.
- RPC clients may ignore the form request. Mitigation: the client must declare `forms: true`; otherwise the host returns `host_unsupported` and the tool falls back.
- Timeout submit can trigger an action with defaults. Mitigation: default is cancel; submit requires all required fields valid; the result carries `timedOut`.
- Required `form` breaks hand-built test contexts. Mitigation: update `createTestUiContext` and any casts; the compiler lists the sites.

---

### 3.6 Contract 6: Feature settings

#### Current OpenZen

- `SettingsSchema` is one flat TypeBox object with `additionalProperties: true` and a `schemaVersion` envelope (`src/core/settings-schema.ts:256-258,259-525`). `Settings` is `Static` of that schema with a few legacy-key omissions (`:554-558`). `CURRENT_SETTINGS_VERSION = 1` (`:257`).
- `SettingsManager` loads global and project layers, validates known leaves, quarantines an unparseable file, migrates legacy keys in `migrateSettings()`, and deep-merges layers (`src/core/settings-manager.ts:493-560,689-769`). `getSettings()` returns a clone (`:772-774`). Writes are queued and lock-backed; `persistScopedSettings()` re-reads under the lock, merges only modified fields, detects per-field/nested conflicts, and writes atomically (`:1089-1199`). `markModified(field, nestedKey)` already supports one nested key (`:1037-1055`).
- `validateSettingsValues()` walks the schema, keeps unknown keys, prunes the smallest invalid known leaf, and reports a warning; values are never echoed (`src/core/config-validation.ts:105-268`). `parseSettingsFile()` splits the envelope and reports an invalid `schemaVersion` (`:45-65`).
- The foundation guard snapshots every settings key's shape hash, requires `--accept-new --reason` for new keys, and requires a retirement entry plus a migration name for type changes (`scripts/check-foundation.mjs:124-204,530-554`; `scripts/foundation/settings-keys.json`; `scripts/foundation/settings-retirements.json`).
- `pi.getSettings()` returns the effective clone (`src/core/agent-session.ts:3684`); there is no feature-scoped settings API.

#### References

- oh-my-pi declares settings next to their domain with a typed `register({ id, type, default, validate?, normalize?, ui? })` handle; ids are dotted paths (`O10` `config/registry.ts:90-197,887`). Domains are imported in `config/all-settings.ts` in panel order (`:51-104`). Invalid configured values warn and fall back to the default; writes are serialized and lock-backed (`O10` `settings.ts:1305,4107-4177`). There is no per-feature namespace enforcement or schema object; it is a typed registry plus dotted-name convention.
- senpi's settings are TypeScript interfaces in `settings-shapes.ts` and per-getter validation/clamping in `settings-manager.ts` (`S9`). It has migrations for legacy keys and retired-key cleanup (`S9` `settings-manager.ts:1028-1110`; `settings-retired-keys.ts`), but no schema artifact, no shape baseline, and no feature namespace. Invalid file handling substitutes `{}` and records an error (`:1012-1025`). Writes are queued, per-path locked, re-merged, and atomically renamed (`:710-749,780-822,1523-1535`).
- Neither reference has an invalid-value quarantine at the leaf level with a reviewed shape baseline; OpenZen's existing `validateSettingsValues` + `check-foundation` is stronger. Keep it.

#### Decision

- **reuse-openzen** `SettingsManager`, `SettingsSchema`, `config-validation.ts`, and the foundation baseline. Add one fixed top-level `features` object whose keys are the registered feature namespaces. Do not add a dynamic `Record<string, unknown>` blob: it would bypass the settings shape baseline, type inference, and per-feature validation.
- **adapt-design** oh-my-pi's per-domain settings modules: each feature declares its own TypeBox schema, defaults, and migrations in `src/<feature>/settings.ts`; a central `FEATURE_SETTINGS` object composes them into `SettingsSchema`. OpenZen keeps its TypeBox schema and baseline instead of OMP's typed-handle registry.
- **reject** senpi's interface-only settings shapes and any dynamic feature-settings blob; neither has the schema/baseline/migration guarantees this contract requires.
- Namespace: `features.<namespace>.<key>`, with `namespace` matching the feature id (`^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`). Reject top-level feature keys (collision risk) and a per-feature dynamic blob (no schema/baseline).
- Bump `CURRENT_SETTINGS_VERSION` to **2** when the feature layer lands. A v1 file has no `features`; it is migrated with defaults. Feature migrations run from the file's version. An older build reading a v2 file treats it as read-only, which is the existing versioning behavior.
- Concurrent writes are per feature namespace: `markModified("features", namespace)` uses the existing nested-key conflict detection, so two processes writing different features both persist; two writes to the same feature keep the on-disk value and report a conflict.

#### Final interfaces

```ts
// packages/coding-agent/src/core/feature-settings.ts
import type { Static, TObject } from "typebox";

export interface FeatureSettingsMigration {
  /** Global settings file version this migration starts at. */
  readonly from: number;
  /** Global settings file version this migration produces. Must be from + 1. */
  readonly to: number;
  /** Mutates the raw feature object in place. Throws to fail the load loudly. */
  migrate(raw: Record<string, unknown>): void;
}

export interface FeatureSettingsDefinition<TSchema extends TObject> {
  /** Must equal the feature id and the FEATURE_SETTINGS key. */
  readonly namespace: string;
  readonly schema: TSchema;
  /** Effective defaults when a stored value is absent. */
  readonly defaults: Static<TSchema>;
  /** Optional semantic validation beyond the TypeBox schema; returns issue paths/messages. */
  readonly validate?: (value: Static<TSchema>) => readonly string[];
  /** Empty for the first version. Migrations are keyed by the global settings version. */
  readonly migrations: readonly FeatureSettingsMigration[];
}

export function defineFeatureSettings<TSchema extends TObject>(
  definition: FeatureSettingsDefinition<TSchema>,
): FeatureSettingsDefinition<TSchema>;

export function getFeatureSettings<TSchema extends TObject>(
  settings: Settings,
  definition: FeatureSettingsDefinition<TSchema>,
): Static<TSchema>;

/** Runs every definition's migrations for the file's version. Mutates settings in place; returns true if any ran. */
export function migrateFeatureSettings(settings: Record<string, unknown>, fromVersion: number): boolean;

export type FeatureSettingsWriteResult =
  | { kind: "saved" }
  | { kind: "conflict"; namespace: string }
  | { kind: "readonly"; reason: string }
  | { kind: "invalid"; issues: readonly string[] }
  | { kind: "failed"; message: string };
```

```ts
// packages/coding-agent/src/core/feature-settings-registry.ts
/**
 * The registered features. Each key is a definition's namespace; `as const` keeps the
 * literal names so FeatureSettings stays precise. A runtime check rejects a key that does
 * not equal its definition's namespace, a duplicate, or an invalid feature id.
 * This module imports feature settings modules; feature modules import only
 * feature-settings.ts, so there is no import cycle.
 */
export const FEATURE_SETTINGS = {
  // "<namespace>": defineFeatureSettings({ ... }),
} as const;

export type FeatureSettings = {
  [K in keyof typeof FEATURE_SETTINGS]?: Static<(typeof FEATURE_SETTINGS)[K]["schema"]>;
};
```

```ts
// packages/coding-agent/src/core/settings-manager.ts
export class SettingsManager {
  // ... existing
  getFeatureSettings<TSchema extends TObject>(
    definition: FeatureSettingsDefinition<TSchema>,
  ): Static<TSchema>;

  setFeatureSettings<TSchema extends TObject>(
    definition: FeatureSettingsDefinition<TSchema>,
    value: Static<TSchema>,
    options?: { scope?: "global" | "project" },
  ): Promise<FeatureSettingsWriteResult>;
}
```

```ts
// packages/coding-agent/src/core/extensions/types.ts (ExtensionAPI)
export interface ExtensionAPI {
  // ... existing
  getFeatureSettings<TSchema extends TObject>(
    definition: FeatureSettingsDefinition<TSchema>,
  ): Static<TSchema>;

  setFeatureSettings<TSchema extends TObject>(
    definition: FeatureSettingsDefinition<TSchema>,
    value: Static<TSchema>,
    options?: { scope?: "global" | "project" },
  ): Promise<FeatureSettingsWriteResult>;
}
```

`ExtensionContext.settings` (contract 3) is the read path for tools; `ExtensionAPI.getFeatureSettings` is the explicit feature-scoped read for commands and event handlers. `pi.getSettings()` remains the full-settings read.

#### Schema composition

- `src/core/feature-settings.ts` is pure: types, `defineFeatureSettings`, read/migrate helpers, and the write result. It imports no feature module. A feature's `settings.ts` imports types from this file (and TypeBox), never from `settings-schema.ts`, so the registry import cannot cycle.
- `src/core/feature-settings-registry.ts` imports every feature's `settings.ts` definition into `FEATURE_SETTINGS`; it throws at module load if a key does not equal `definition.namespace`, if a namespace is duplicated, or if a namespace is not a valid feature id. A feature's `settings.ts` imports only TypeBox and `feature-settings.ts` types/helpers, never feature runtime modules; the registry can import them without a cycle or a feature-load side effect.
- `src/core/settings-schema.ts` imports the registry and builds:
  ```ts
  const featureSettingsProperties = Object.fromEntries(
    Object.entries(FEATURE_SETTINGS).map(([namespace, definition]) => [namespace, definition.schema]),
  );
  // inside settingsProperties:
  features: Type.Optional(
    Type.Object(featureSettingsProperties, {
      additionalProperties: false,
      description: "Feature settings, keyed by feature namespace.",
    }),
  ),
  ```
  The runtime schema is dynamic, so `Settings` overrides the `features` type explicitly:
  ```ts
  export interface Settings extends Omit<SettingsInput, "queueMode" | "retry" | "showCacheMissNotices" | "skills" | "websockets" | "features"> {
    retry?: RetrySettings;
    skills?: string[];
    features?: FeatureSettings;
  }
  ```
- `getFeatureSettings` resolves the definition by `namespace` in `FEATURE_SETTINGS`; a definition whose `schema` is not the registered schema is a programmer error (throw). It merges the stored object over `defaults` field by field for plain objects; arrays replace; `undefined` stored values use the default. It returns a fresh object.
- `setFeatureSettings` performs the same registry identity check, then validates `value` with `Value.Check(definition.schema, value)` and `definition.validate`, then:
  - global: replace `globalSettings.features[namespace]`, `markModified("features", namespace)`, `save()`, `await flush()`;
  - project: `updateProjectSettings("features", ...)` with `markProjectModified("features", namespace)`; requires project trust.
  It returns `invalid` before touching memory; `conflict` when the per-feature conflict is recorded during flush; `readonly` when the layer cannot write; `failed` for a recorded write error.
- `migrateFeatureSettings(settings, fromVersion)` is called by `SettingsManager.migrateSettings(settings, fromVersion)` after the legacy core migrations. If `settings.features` is absent, nothing runs. Each definition's migrations must be contiguous from `1`; a missing path throws a load error (fail closed, the file is quarantined or read-only per existing behavior). Each migration is a named function (`function migrateTaskSettingsV1ToV2(raw) { ... }`), not an anonymous arrow, so `check-foundation` can collect its name from `migration.migrate.name`.
- `CURRENT_SETTINGS_VERSION = 2`; `SettingsFileSchema`'s `schemaVersion` default follows it. `migrateSettings` gains the `fromVersion` parameter; every load/save call site passes `parsedFile.schemaVersion ?? 1`.

#### Invalid values and quarantine

- `validateSettingsValues()` already prunes the smallest invalid known leaf and records `Invalid value for setting "features.<ns>.<key>" ...; using the default.` Unknown feature names are reported as unknown keys and kept (existing policy). An invalid feature object (for example an array where an object is expected) is pruned as a whole.
- A feature's `getFeatureSettings` always returns defaults merged with the surviving stored values, so a pruned leaf reads as its default in the same session.
- A whole file that is not JSON is quarantined by `quarantineInvalidFile` as today; no feature-specific catch.
- `setFeatureSettings` never writes an invalid value; it returns `invalid` with issue paths.

#### Baseline update process

1. Land the feature's `settings.ts` and `FEATURE_SETTINGS` entry.
2. Run `npm --prefix packages/coding-agent run generate:schemas` to update `schemas/settings.schema.json`.
3. Run `npm run check:foundation -- --accept-new --reason "add features.<ns> settings"` to add the new keys to `scripts/foundation/settings-keys.json`.
4. For a changed existing feature key, add a `settings-retirements.json` entry `{ "from": "features.<ns>.<key>", "to": "features.<ns>.<key>", "typeChange": true }` and implement the migration; the guard requires the migration name to appear in the feature migration registry.
5. For a removed key, add `{ "from": "features.<ns>.<key>", "to": null }` and a migration that deletes it; `--update` shrinks the baseline only after the retirement is present.
6. `check-foundation` loads `FEATURE_SETTINGS` in addition to `settings-manager.ts` when collecting migration names, so a feature migration outside `migrateSettings` is still recognized. The script must not require a reference checkout or network.

#### Files to add or change

- Add: `src/core/feature-settings.ts` (types/helpers), `src/core/feature-settings-registry.ts` (feature imports and `FEATURE_SETTINGS`).
- Change: `src/core/settings-schema.ts` (`features`, version 2, `Settings` override; imports the registry).
- Change: `src/core/settings-manager.ts` (`migrateSettings(settings, fromVersion)`, `getFeatureSettings`, `setFeatureSettings`, nested mark).
- Change: `src/core/extensions/types.ts` (`ExtensionAPI` methods).
- Change: `src/core/extensions/loader.ts`/`runner.ts` (bind the two API actions; `getFeatureSettings`/`setFeatureSettings` in `ExtensionActions`/`ExtensionRuntime`).
- Change: `src/core/agent-session.ts` (`_bindExtensionCore` actions).
- Change: `scripts/check-foundation.mjs` (feature settings definitions and migration names).
- Change: `schemas/settings.schema.json`, `scripts/foundation/settings-keys.json` (generated/accepted).
- Tests: `test/feature-settings.test.ts` (schema composition, defaults, invalid leaf, unknown namespace), `test/feature-settings-migration.test.ts` (v1→v2, per-feature migration, missing migration), `test/feature-settings-concurrency.test.ts` (two managers, different features persist; same feature conflicts), `scripts/check-foundation.test.mjs` (feature key baseline and migration names).

#### Compatibility and migration

- Existing settings keys are unchanged; `features` is additive. A v1 file loads with no `features` and defaults; its first write becomes `schemaVersion: 2`.
- A v2 file is read-only to an older build (existing `schemaVersion > CURRENT_SETTINGS_VERSION` rule). This is intentional and documented in the changelog when implementation lands.
- Project settings can carry `features`; project writes require trust, as today. Feature commands default to global.
- The `Settings` type gains `features?: FeatureSettings`; no existing consumer breaks.
- Invalid values quarantine at the leaf, not the file; a feature typo never makes the whole settings file unreadable.

#### Risks

- Global version bump makes older builds read-only. Mitigation: the bump is the documented durable-format rule; the migration writes a `.bak` before rewriting.
- Feature settings schemas can drift from the central registry. Mitigation: `FEATURE_SETTINGS` is the only source; `check-foundation` and the schema generator both consume it; a namespace/key test fails on mismatch.
- Concurrent writes to the same feature still conflict. Mitigation: the result kind is explicit; feature commands can re-read and retry. Different features do not conflict.
- A feature migration that throws can make settings load fail. Mitigation: fail closed with the existing quarantine/read-only behavior and a test; migrations must be deterministic and side-effect free.

### 3.7 Contract 7: Job and subagent interface

#### Current OpenZen

- There is no job registry, no background job record, and no `jobs` capability on `ExtensionContext`. `ExtensionToolContext.executeTool()` is the only nested-work seam (`src/core/extensions/types.ts:412-424`; `src/core/extensions/runner.ts:980-1007`; `src/core/agent-session.ts:3727-3728`).
- A tool can run work synchronously inside `execute()` and stream partial results with `onUpdate`, but work that outlives the call, can be cancelled, or is observed by the footer has no contract.
- The session settles when the agent turn settles; there is no way for a feature to say "this session owns N running jobs" or to cancel them on `session_shutdown`.

#### References

- oh-my-pi's `AsyncJobManager` is a process-root registry with owner-scoped jobs. `AsyncJob` carries `id`, `type` (`bash | task | eval`), `status` (`running | completed | failed | cancelled`), `startTime`, `endTime?`, `label`, `intent?`, `request?`, `abortController`, `promise`, `resultText?`, `errorText?`, `structured?`, `progressText?`, `latestDetails?`, `ownerId?`, `agentId?`, `process?`, `widgetInputs?`, `queued?`, and `foreground?` (`O8` `async/job-manager.ts:69,142-224`). The manager exposes register, cancel, get/list, delivery sinks, retries, `cancelAll`, `waitForAll`, `dispose({timeoutMs:3000})`, and owner-scoped delivery (`:386-1162`). Session shutdown unregisters its sink, cancels/evicts owner jobs with a shutdown reason, and awaits dispose (oh-my-pi @8113bb78 `packages/coding-agent/src/session/agent-session.ts:4083,7509-7524`). Job widgets consume `JobTextSource`/`JobWidgetBrief` and a `JobWidgetState` view (`S6`; oh-my-pi @8113bb78 `packages/coding-agent/src/job-widgets/types.ts:20-130`). This is the most complete lifecycle reference, but it is process-global, Bun-backed in places, and tied to OMP's job-widget/JSX surface.
- senpi's `RunBackgroundJob` is deliberately minimal: `{ kind: "bash" | "eval_cell"; id; description?; stop(turnId?): Promise<void> }`, with `RunBackgroundJobs` keyed by the turn that started the job and `stop(turnId)` returning stopped/failed lists (`S5` `run-background-jobs.ts:13-34,43-78`). Liveness is a fold of turn state, child records, monitors, and wake sources (`S7` `session-liveness/state.ts:11-31`; `child-tasks.ts:6-39`). It has no generic result collection or subagent job type.
- oh-my-pi's Task tool declares `approval = "exec"` and spawns subagents as `AsyncJobManager` jobs (`O9` `task/index.ts:712-735,1589`). Its spawn policy is a settings/frontmatter allowlist with depth and self-spawn checks, not an approval target (`O9` `task/spawn-policy.ts:10-95`).
- pi baseline exposes no job interface in its extension context (`P3:169-350`); OpenZen has no job registry today either.

#### Decision

- **adapt-design** oh-my-pi's job lifecycle (status, progress, owner, cancellation, result, delivery/liveness) and senpi's turn-scoped stop semantics. Write a Node-native, session-scoped `JobRegistry` with a generic job kind, no process-global state, no Bun process object, no JSX widget.
- **rewrite-from-design** the registry, event stream, result collection, and restore layer. OpenZen jobs are `JobHandle`s owned by one `AgentSession`; the registry is exposed as `ctx.jobs`; the TUI/footer consumes `getLiveness()` and `subscribe()` rather than a job-widget model.
- Implement the generic registry **now**, not with the Task feature. The lifecycle, cancellation, event, liveness, and restore semantics are generic and would otherwise be invented twice. Task supplies a `JobSpec` runner that spawns a child agent; it does not change the registry interface.
- Job kinds are feature-owned strings prefixed by the feature id (`task.subagent`, `bash.background`). The core reserves `core.*` for infrastructure. A feature manifest declares every kind it starts; `check-features` rejects an undeclared kind only when the harness observes it (runtime kinds are open by type).
- Jobs are process-local. A job that was running when the session file was closed is restored as `lost`; Task may add revival on top of the recorded descriptor, but the foundation does not silently re-run work.

#### Final interfaces

```ts
// packages/coding-agent/src/core/jobs/types.ts
export type JobId = string;
/** Feature-owned, e.g. "task.subagent". Core kinds use "core.*". */
export type JobKind = string;
export type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "lost";

export interface JobDescriptor {
  readonly id: JobId;
  readonly kind: JobKind;
  readonly label: string;
  readonly parentToolCallId?: string;
  readonly parentSessionId: string;
  readonly createdAt: number;
}

export interface JobProgress {
  readonly message?: string;
  readonly percent?: number;
  /** Bounded, serializable status details for renderers. */
  readonly details?: unknown;
}

export interface JobResult<T = unknown> {
  readonly content: (TextContent | ImageContent)[];
  readonly details?: T;
  readonly structuredContent?: JsonValue;
  readonly isError?: boolean;
}

export interface JobError {
  readonly message: string;
  readonly code?: string;
}

export type JobOutcome<T = unknown> =
  | { status: "completed"; result: JobResult<T> }
  | { status: "failed"; error: JobError }
  | { status: "cancelled"; reason?: string }
  | { status: "lost"; reason: string };

export type JobEvent =
  | { type: "job_started"; job: JobDescriptor; at: number }
  | { type: "job_progress"; jobId: JobId; progress: JobProgress; at: number }
  | {
      type: "job_finished";
      jobId: JobId;
      status: "completed" | "failed" | "cancelled" | "lost";
      result?: JobResult;
      error?: JobError;
      reason?: string;
      at: number;
    };

export interface JobRunContext {
  readonly jobId: JobId;
  /** Aborted by JobHandle.cancel(), session shutdown, or the job's timeout. */
  readonly signal: AbortSignal;
  readonly cwd: string;
  readonly agentDir: string;
  readonly model: Model<any> | undefined;
  readonly ui: ExtensionUIContext;
  readonly settings: Settings;
  readonly session: ExtensionSessionContext;
  reportProgress(progress: JobProgress): void;
  /** Runs a tool through the same approval/hook pipeline as a model call. */
  executeTool(name: string, args: unknown, options?: ExecuteToolOptions): Promise<AgentToolCallOutcome>;
}

export interface JobSpec<T = unknown> {
  readonly kind: JobKind;
  readonly label: string;
  readonly parentToolCallId?: string;
  /** Abort and fail with code "job_timeout" after this long. */
  readonly timeoutMs?: number;
  run(ctx: JobRunContext): Promise<JobResult<T>> | JobResult<T>;
}

export interface JobSnapshot {
  readonly descriptor: JobDescriptor;
  readonly status: JobStatus;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly progress?: JobProgress;
  readonly resultSummary?: string;
  readonly error?: JobError;
}

export interface JobLiveness {
  readonly running: number;
  readonly queued: number;
  readonly byKind: Readonly<Record<JobKind, { running: number; queued: number }>>;
}

export interface JobWaitOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface JobHandle<T = unknown> {
  readonly id: JobId;
  readonly descriptor: JobDescriptor;
  status(): JobStatus;
  outcome(): JobOutcome<T> | undefined;
  cancel(reason?: string): Promise<boolean>;
  wait(options?: JobWaitOptions): Promise<JobOutcome<T>>;
  events(): AsyncIterable<JobEvent>;
}

export interface JobRegistry {
  start<T>(spec: JobSpec<T>): JobHandle<T>;
  get(id: JobId): JobHandle | undefined;
  list(filter?: { kind?: JobKind; status?: JobStatus }): readonly JobSnapshot[];
  cancel(id: JobId, reason?: string): Promise<boolean>;
  cancelAll(filter?: { kind?: JobKind }): Promise<void>;
  getLiveness(): JobLiveness;
  subscribe(listener: (event: JobEvent) => void): () => void;
  /** Mark jobs recorded from a previous process as lost and emit job_finished/lost for each. */
  restore(records: readonly JobRecord[]): void;
  dispose(): void;
}

export interface JobRecord {
  readonly id: JobId;
  readonly kind: JobKind;
  readonly label: string;
  readonly parentToolCallId?: string;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly status: JobStatus;
  readonly resultSummary?: string;
}
```

```ts
// packages/coding-agent/src/core/jobs/errors.ts
export class JobWaitTimeoutError extends Error {}
export class JobWaitAbortedError extends Error {}
export class JobDisposedError extends Error {}
export class JobResultTooLargeError extends Error {}
```

`MAX_JOB_RESULT_BYTES = 262_144` (256 KiB) and `MAX_JOB_RESULT_SUMMARY_CHARS = 4_096` are constants in `types.ts` or `registry.ts`. A result that exceeds the byte cap fails the job with code `job_result_too_large`; the feature must spill the full payload itself (session entry, artifact file) and return a summary.

#### Registry semantics

- **Start.** `start()` validates the spec, allocates `crypto.randomUUID()`, records the descriptor, appends a `core.job` custom entry with status `queued`, emits `job_started` when the run begins, and returns a handle immediately. The run starts on a microtask, so the caller can subscribe before work begins. `start()` throws `JobDisposedError` after `dispose()`.
- **Status.** `queued -> running -> completed | failed | cancelled`; `restore()` maps `queued/running` to `lost`. `status()` is live; `outcome()` is set exactly once at settlement.
- **Progress.** `reportProgress()` updates the latest progress, emits `job_progress`, and updates the `core.job` entry at most once per second (coalesced) to avoid session-file churn. Progress is bounded to 8 KiB of serialized detail; larger details are dropped with a warning.
- **Completion.** A resolved `JobResult` stores the content/details/structuredContent, emits `job_finished/completed`, appends a final `core.job` entry, and resolves all waiters. A thrown error becomes `failed` with `{message, code?}`; a thrown `JobResultTooLargeError` uses code `job_result_too_large`.
- **Cancellation.** `cancel()` aborts the run signal and marks `queued` jobs cancelled before they run. For a running job it waits up to `JOB_CANCEL_SETTLE_TIMEOUT_MS = 5_000` for the run to settle; if it does not, the job is marked `cancelled`, late results are ignored, and the handle is detached. `cancel()` returns true only when the job existed and was not already settled. `cancelAll()` cancels in start order, collects failures, and never rejects.
- **Timeout.** `JobSpec.timeoutMs` aborts the signal and fails with `{code:"job_timeout"}` unless the run settles first.
- **Wait.** `wait()` resolves `JobOutcome`; it rejects only for the waiter's own `signal` (`JobWaitAbortedError`) or `timeoutMs` (`JobWaitTimeoutError`). A normal failed/cancelled/lost job resolves with that outcome, never rejects.
- **Events.** `subscribe()` receives every job event; a listener throw is contained and reported through the extension error listener. `events()` yields live events; if the job already settled it yields the single `job_finished` event. There is no replay of progress.
- **Liveness.** `getLiveness()` counts `queued` and `running` jobs by kind. It is computed from the live registry, not persisted. Consumers recompute on each job event; the registry does not emit a separate liveness event.
- **Dispose.** `dispose()` cancels all jobs, closes subscribers, clears handles, and marks the registry unusable. `AgentSession` calls it on session shutdown/dispose before the runner is invalidated.
- **Session record.** `core.job` is a core-owned typed custom entry (contract 8) with `{id, kind, label, parentToolCallId?, startedAt, endedAt?, status, resultSummary?}`. The registry appends `queued` on start, updates at most once per second, and appends the final record. A failed append warns and does not fail the job. `restore()` reads the latest record per job id from the active branch; records with `queued/running` become `lost`, and restore appends a `core.job` record with status `lost` so a subsequent resume does not re-mark the same job.
- **Context.** `AgentSession` constructs the registry with a `createJobContext(jobId, signal, reportProgress)` factory that binds `ui`, `settings`, `session`, `cwd`, `agentDir`, `model`, and `executeTool` to the job. `executeTool` uses the same nested-call path as a tool (`AgentSession._executeNestedToolCall`) and therefore the same approval gate, hooks, and event stream. A job does not inherit the parent call's approval grant; each nested tool call is authorized on its own. A job body must perform filesystem, network, and process effects through `executeTool` or a registered tool; direct Node side effects are outside the approval gate and are not a supported feature-job path.
- **Subagent jobs.** Task's `JobSpec.run` creates a child `AgentSession`, runs a prompt, streams progress, and returns its final message as the result. The child session has its own approval gate, so a subagent spawn approval authorizes the spawn, not its nested calls. Grant inheritance, if wanted, is Task-feature policy over a generic `ApprovalGate` seam; it is not part of this contract.

#### What the Task feature supplies

- `task.subagent` `JobSpec` and the `task` tool.
- Child `AgentSession` construction, agent definition discovery, depth/spawn policy, model selection, and prompt assembly.
- A TUI job panel/footer using `ctx.jobs.subscribe()` and `getLiveness()`.
- Revival policy for `lost` subagent jobs (the registry already records descriptors and results).
- No change to `JobRegistry`, `JobHandle`, `JobEvent`, `JobResult`, or `JobRecord` is expected. If Task needs a new field, it goes through the same contract review, not a private side channel.

#### Files to add or change

- Add: `src/core/jobs/types.ts`, `src/core/jobs/registry.ts`, `src/core/jobs/errors.ts`.
- Change: `src/core/extensions/types.ts` (`ExtensionContext.jobs`, `ExtensionContextActions.getJobRegistry`).
- Change: `src/core/extensions/runner.ts` (default no-op registry, guarded getter, bindCore).
- Change: `src/core/agent-session.ts` (create/dispose/restore, job context factory, `core.job` writes).
- Change: `src/core/feature-session-entries.ts` (`core.job` definition; contract 8).
- Tests: `test/jobs/registry.test.ts`, `test/jobs/cancellation.test.ts`, `test/jobs/events-liveness.test.ts`, `test/jobs/session-restore.test.ts`, `test/jobs/context.test.ts`, `test/suite/jobs-harness.test.ts`.

#### Test boundary

- Unit: start/queued/running/completed, failed result, thrown error, timeout, cancel before start/running, cancel after settle, wait timeout/abort, event order, subscribe/unsubscribe, liveness counts, result size cap, progress coalescing, dispose.
- Session: `session_shutdown` cancels all; a replaced session cannot reach the old registry; `core.job` records on start/settle; restore marks running/queued lost and emits one `job_finished/lost` per record; a malformed record is skipped with a warning.
- Harness: a feature tool starts a job through `ctx.jobs.start`, returns the id, a second tool waits/cancels it, the faux provider sees the tool results, and the session disposes without a leaked timer or pending promise.

#### Compatibility and migration

- New capability; no existing tool behavior changes. `ctx.jobs` is additive.
- Jobs are process-local and not persisted as runnable work; `core.job` records are metadata. No session file version bump; `core.job` is a typed custom entry (contract 8).
- The default registry for hand-built runners is a no-op that returns disposed handles; tests that do not bind a session still compile.
- No new dependency; no `Bun.spawn`, no native process handle. A job that needs a process uses the existing `exec`/bash tools through `executeTool`.

#### Risks

- A run that ignores its abort signal can outlive `cancel()`. Mitigation: settle timeout, status is cancelled, late result ignored, and the session shutdown path does not wait indefinitely.
- Unbounded results can exhaust memory. Mitigation: 256 KiB cap and summary; features spill.
- Job records can bloat the session file. Mitigation: coalesced progress writes, one final record, and 4 KiB summary.
- Task may be tempted to bypass `executeTool`. Mitigation: `JobRunContext` exposes `executeTool` as the only tool path; a job that calls a tool implementation directly is a review defect.

---

### 3.8 Contract 8: Session extension points

#### Current OpenZen

- `SessionEntryBase` has `type`, `id`, `parentId`, `timestamp`; `CustomEntry` is `{ type:"custom", customType, data? }`; `CustomMessageEntry` is `{ type:"custom_message", customType, content, details?, display }` (`src/core/session-manager.ts:76-208`). `SessionEntry` is the union of 11 tags (`:202`). `CURRENT_SESSION_VERSION = 3` and `SESSION_ENTRY_INTRODUCED_IN` maps every tag to 3 (`src/core/session-versions.ts:4-23`).
- `appendCustomEntry(customType, data?)` and `appendCustomMessageEntry(customType, content, display, details?)` append to the current leaf (`src/core/session-manager.ts:1526-1593`). `getBranch(fromId?)` walks parent links root→leaf (`:1705-1715`); `getEntries()` returns all branches (`:1766`); `getLabel()` reads the label map (`:1668-1670`).
- The session loader parses JSON lines and trusts the shape; it does not validate `data` (`src/core/session-loader.ts:160-180`). Migrations only handle file versions 1→2 and 2→3 (`src/core/session-manager.ts:294-374`; `src/core/session-versions.ts`).
- Extensions can scan entries by `customType` manually; there is no typed registry, no per-entry schema version, and no branch-isolated read helper. A feature that appends on branch A and reads all entries will see branch B's state.
- `pi.appendEntry()` exists (`src/core/extensions/types.ts:1869-1870`; `src/core/agent-session.ts:3666-3671`), but it has no type/schema/version.

#### References

- oh-my-pi's `SessionEntryBase` adds `runtime?` and `activeLeafId?: string | null`; an off-branch entry records the active leaf at append time so resume replays the right leaf (`O7` `session-entries.ts:140-155,483-500`). `CustomEntry` and `CustomMessageEntry` have `customType` and untyped `data`/`details`; there is no per-entry schema version (`:314-318,451-461`). `CURRENT_SESSION_VERSION = 3`; migrations are v1→v2 (ids/parents) and v2→v3 (`hookMessage` role) (`O7` `session-migrations.ts:13-77`). Branching moves the leaf without mutating entries; a branched session copies root→leaf and strips `activeLeafId` (`O7` `session-manager.ts:4398,4466,4491-4506`).
- senpi's `CustomEntry` adds `startupBookkeeping?`; its session version is 3 and it has no per-entry schema version (`S8` `session-manager.ts:233,387-426`). It appends custom entries at `:2690-2702` and custom messages at `:2748-2767`.
- Neither reference has a typed entry registry or branch-isolated feature restore. OMP's `activeLeafId` is the closest branch-isolation mechanism, but OpenZen always appends to the current leaf, so it is not needed for the foundation.

#### Decision

- **reuse-openzen** OpenZen's `CustomEntry`: add an optional `schemaVersion` field. Leave `CustomMessageEntry` unchanged. Keep the core entry tags and the session file version at 3.
- **adapt-design** OMP's branch/active-leaf semantics: OpenZen's entries are already branch-linked; the new helper reads only the active branch. Do not add `activeLeafId` now: no foundation feature appends an off-branch entry; a job result is appended to the current leaf by the job's session, and a feature that needs off-branch records must use a generic append-to-leaf API rather than a private leaf pointer.
- **rewrite-from-design** the typed entry layer: a feature-owned definition (`customType`, version, TypeBox schema, migrations) plus a branch-isolated read result and a validating append. This is OpenZen-native because neither reference has it.
- `session-versions.ts` **does not change**: the session file format remains v3, and the custom entry tags remain `custom`/`custom_message` at v3. Per-feature versions are not core entry tags. `SessionEntry` **does change** (optional `schemaVersion` on `CustomEntry`; `CustomMessageEntry` is unchanged). A second foundation baseline tracks feature custom types and versions.

#### Final interfaces

```ts
// packages/coding-agent/src/core/feature-session-entries.ts
import type { Static, TSchema } from "typebox";

export interface FeatureSessionEntryMigration {
  /** Stored version this migration starts at. Absent schemaVersion is version 0. */
  readonly from: number;
  readonly to: number;
  migrate(data: unknown): unknown;
}

export interface FeatureSessionEntry<T = unknown> {
  /** Namespaced: "<feature-id>.<entry-name>", e.g. "task.run". Core types use "core.*". */
  readonly customType: string;
  /** Current version written by this build. Must be >= 1. */
  readonly version: number;
  readonly schema: TSchema;
  /** Contiguous migrations from 0 (or from the first version the feature ever wrote). */
  readonly migrations: readonly FeatureSessionEntryMigration[];
}

export interface FeatureSessionEntryIssue {
  readonly entryId: string;
  readonly customType: string;
  readonly reason: "schema" | "migration" | "version";
  readonly message: string;
}

export interface StoredFeatureSessionEntry<T = unknown> {
  readonly entryId: string;
  readonly parentId: string | null;
  readonly timestamp: string;
  readonly customType: string;
  readonly schemaVersion: number;
  readonly data: T;
}

export interface FeatureSessionReadResult<T = unknown> {
  readonly entries: readonly StoredFeatureSessionEntry<T>[];
  readonly issues: readonly FeatureSessionEntryIssue[];
}

export function defineFeatureSessionEntry<TSchema extends TSchema>(definition: {
  readonly customType: string;
  readonly version: number;
  readonly schema: TSchema;
  readonly migrations: readonly FeatureSessionEntryMigration[];
}): FeatureSessionEntry<Static<TSchema>>;

export function readFeatureSessionEntries<T>(
  manager: ReadonlySessionManager,
  definition: FeatureSessionEntry<T>,
  options?: { leafId?: string },
): FeatureSessionReadResult<T>;
```

```ts
// packages/coding-agent/src/core/session-manager.ts
export interface CustomEntry<T = unknown> extends SessionEntryBase {
  type: "custom";
  customType: string;
  /** Per-customType data version. Absent on entries written before this contract; read as 0. */
  schemaVersion?: number;
  data?: T;
}

export interface CustomMessageEntry<T = unknown> extends SessionEntryBase {
  type: "custom_message";
  customType: string;
  content: string | (TextContent | ImageContent)[];
  details?: T;
  display: boolean;
}

appendCustomEntry(
  customType: string,
  data?: unknown,
  options?: { schemaVersion?: number },
): string;
```

`CustomMessageEntry` is deliberately unchanged: its `details` are renderer metadata for a message that participates in LLM context, not feature state. A feature that needs versioned metadata for a message writes a custom entry keyed by the message entry id. This keeps one typed session-state contract instead of two nearly identical ones.

`FeatureSessionEntry` is the type referenced by `ExtensionSessionContext.entries/append` in contract 3.

#### Read, migrate, append semantics

- **Branch.** `readFeatureSessionEntries(manager, def, {leafId})` walks `manager.getBranch(leafId)` (current leaf when omitted), filters `type === "custom" && customType === def.customType`, and returns records oldest→newest. `getEntries()` is never used by the helper. `custom_message` entries are not included in the typed custom-entry read; a feature that needs message details uses a separate `FeatureSessionMessage` definition (below).
- **Version.** `entry.schemaVersion ?? 0` is the stored version. If it equals `def.version`, validate against `def.schema`. If it is lower, apply migrations in order; a gap, a non-contiguous chain, or a migration throw produces an issue and skips that entry. If it is higher than `def.version`, produce a `version` issue and skip (forward compatibility is explicit, not guessed).
- **Validation.** `Value.Check(def.schema, data)` after migration. A failure produces a `schema` issue and skips the entry. Errors never throw out of `read`; feature code receives `{entries, issues}` and can report them. A returned record's `schemaVersion` is the effective version after migration (`def.version`), not the raw stored field.
- **Append.** Validate the data before writing; invalid data throws (programmer error). Append the entry with `schemaVersion: def.version`; the entry is a child of the current leaf. `ExtensionSessionContext.append` emits `entry_appended`.
- **Legacy data.** A feature whose first version is 1 may omit a 0→1 migration; absent version + schema-valid data is accepted as version 1. If the legacy shape differs, the feature provides `0 -> 1`. `defineFeatureSessionEntry` rejects a non-empty migration chain that does not start at 0 or is not contiguous.
- **Custom messages.** `CustomMessageEntry.details` remains untyped renderer metadata. A feature that needs versioned metadata for a message writes a `custom` entry keyed by the message entry id; the message content itself is already restored by the session context. This keeps the typed version/migration contract on one entry kind.
- **Restore.** Features call `ctx.session.entries(def)` during `session_start` (reason `startup|resume|fork|new|reload`). Core does not auto-restore feature state; the job registry is the only core consumer (`core.job`). A fork copies branch entries and the helper returns the copied entries; a new session returns none.
- **Labels.** Labels remain global by entry id (`getLabel`/`appendLabelChange`); they are not branch-local. The facade `getLabel`/`setLabel` delegates to the existing methods; no schema change.

#### Versioning and baselines

- `session-versions.ts` stays at `CURRENT_SESSION_VERSION = 3`; `SESSION_ENTRY_INTRODUCED_IN` keeps `custom`/`custom_message` at 3. Add a comment that per-customType versions live in `feature-session-entries-registry.ts` and are validated by the feature baseline, not by the file-version map.
- Add `scripts/foundation/feature-session-entries.json`:
  ```json
  {
    "version": 1,
    "entries": {
      "core.job": { "version": 1, "feature": "core", "reason": "job lifecycle record" }
    },
    "retired": []
  }
  ```
  `scripts/check-foundation.mjs` imports `FEATURE_SESSION_ENTRIES` from `src/core/feature-session-entries-registry.ts`, checks that every definition is recorded at the same version, that no recorded entry disappeared without a `retired` row, and that a version change has a named migration function (`migration.migrate.name`) in the definition. New entries require `--accept-new --reason`; removals require a `retired` row (or a dedicated retirement invocation, matching the settings style).
- The existing `scripts/foundation/session-entries.json` is unchanged: it tracks core entry tags, not customTypes.

#### Files to add or change

- Add: `src/core/feature-session-entries.ts` (types, read helper, `core.job` definition), `src/core/feature-session-entries-registry.ts` (feature imports and `FEATURE_SESSION_ENTRIES`).
- Change: `src/core/session-manager.ts` (`CustomEntry.schemaVersion` and `appendCustomEntry` options; `CustomMessageEntry` unchanged).
- Change: `src/core/extensions/types.ts` (`ExtensionSessionContext.entries/append` use these types).
- Change: `src/core/agent-session.ts` (facade implementation, `setEntryLabel`, `entry_appended`).
- Change: `scripts/check-foundation.mjs`, add `scripts/foundation/feature-session-entries.json`.
- Tests: `test/session/feature-session-entries.test.ts` (append/read/version), `test/session/feature-session-branch.test.ts` (branch isolation, fork copy), `test/session/feature-session-migration.test.ts` (0→1, gap, future version), `test/session/feature-session-invalid.test.ts` (schema issue), `scripts/check-foundation.test.mjs` (feature entry baseline).

#### Compatibility and migration

- `schemaVersion` is optional on `CustomEntry`; old session files load unchanged and read as version 0. New typed entries write the field; an older build ignores it (JSON extra field).
- `CustomMessageEntry` is unchanged; its `details` remain renderer metadata.
- The session file version remains 3, so no file-level migration or read-only downgrade is introduced.
- The `SessionEntry` union tags are unchanged; an exhaustive switch does not need a new case.
- A feature that changes its entry schema must bump `version`, add a contiguous migration, and update the baseline; an old entry is migrated on read, not rewritten in the file.
- `pi.appendEntry()` keeps working without a version; it is the untyped escape hatch and is not the feature contract.

#### Risks

- A feature reads `sessionManager.getEntries()` directly and leaks branch state. Mitigation: the facade is the documented path; the harness test branches and asserts isolation; code review rejects direct `getEntries()` in feature code.
- A migration throws on user data. Mitigation: the helper catches per entry, reports an issue, and skips; the session remains loadable.
- A future-version entry is silently dropped. Mitigation: it is reported as a `version` issue; the feature can surface it.
- A feature may write untyped custom messages and subsequently want versioned metadata. Mitigation: the contract directs that metadata to a `custom` entry keyed by the message id; no second version path is added.

---

### 3.9 Contract 9: Reference evaluation, feature harness, provenance

#### Current OpenZen

- `scripts/check-foundation.mjs` is the reviewed-baseline guard for settings keys, session entry tags, environment access, identity, and built-in tool approval/targets (`scripts/check-foundation.mjs:1-786`). It supports `--update`, `--accept-new --reason`, and JSON output; `npm run check` never passes either flag (`package.json`; `AGENTS.md:70-72`).
- `scripts/generate-references.ts` generates model configuration reference docs from TypeBox schemas; it is not a feature provenance tool (`packages/coding-agent/scripts/generate-references.ts:1-177`).
- `test/suite/harness.ts` creates a faux-provider `AgentSession` with temp dirs, settings, extension factories, and event capture (`test/suite/harness.ts:111-281`). `test/utilities.ts` loads only the supplied extension factories as inline extensions (`:198-221`).
- `UPSTREAM.md` records the pi base and backport table only. `AGENTS.md` says to record feature upstream source/commit/deviations in `UPSTREAM.md`, but no manifest, reference matrix, or validator exists.
- There is no `plans/` directory and no feature provenance document.

#### References

- senpi's provenance discipline is the change-fragment system: one PR file, one block per log, four canonical headings, tracker coverage by exact path, and a release-time compiler (`S10`). It solves fork merge conflicts, not feature evaluation.
- senpi's builtin registry records `id/factory/requires/internal` and load order; its `SourceInfo` records per-resource path/source/scope/origin (`S1`; `S2` `source-info` equivalent). It has no feature manifest.
- oh-my-pi's inventory records extension kind/id/name/path/source/state and tool provenance (`O11` `inventory/types.ts:14-89`; `O2` `SourceInfo`). It has no repo-wide feature reference matrix or upstream-sync provenance; the only upstream pins are security references (`O11` note). Its settings domains are imported centrally, which is a useful model for a central feature registry but not a provenance record (`O10` `all-settings.ts:51-104`).
- senpi's `packages/coding-agent/test/suite/harness.ts` at `0ed4b06a` is the faux-provider pattern OpenZen's harness descends from; oh-my-pi's tests use Bun-test helpers under `packages/coding-agent/test/helpers/` at `8113bb78` and are not adopted. Neither reference has a manifest-asserting feature harness; oh-my-pi's inventory records extensions, not feature provenance.

#### Decision

- **reuse-openzen** `scripts/check-foundation.mjs` and `test/suite/harness.ts`: add a feature check and a feature harness; do not build a second validation framework.
- **adapt-design** senpi's change discipline into manifest fields: exact reference paths, deviations, why the reference could not be used as-is, and the expected conflict surface.
- **rewrite-from-design** the feature manifest, reference matrix, and harness assertions. They are OpenZen-native and machine-checked.
- **reject** senpi's four-heading prose format; it is for a mergeable fork, not an OpenZen feature.
- A feature is not "ported" until its manifest has every reference row, every reference row has a decision, and the feature harness proves the declared tools/settings/entries/jobs exist at runtime.

#### Final interfaces

The manifest shape is `FeatureManifest` in 3.1. The reference matrix is the aggregate of every feature manifest plus the repository pins in `scripts/foundation/references.json` (3.1). The validator and harness are:

```ts
// test/suite/feature-harness.ts
import type { FeatureModule } from "../../src/extensions/index.ts";
import type { FeatureManifest } from "../../src/extensions/feature-manifest.ts";
import type { ApprovalChoice, ApprovalPromptRequest, FeatureTrust } from "../../src/core/approval.ts";
import type { ExtensionFormRequest, ExtensionFormResult } from "../../src/core/extensions/types.ts";
import type { JobEvent } from "../../src/core/jobs/types.ts";

export interface FeatureHarnessOptions {
  feature: FeatureModule;
  manifest?: FeatureManifest;
  /** Defaults to { hasFeatureId: (id) => id === feature.id }; tests can add fixture ids. */
  featureTrust?: FeatureTrust;
  models?: FauxModelDefinition[];
  settings?: Partial<Settings>;
  approvalMode?: ApprovalMode;
  /** Scripted answers, consumed in order; the last one repeats. */
  approvalChoices?: readonly ApprovalChoice[];
  /** Added in M3; the M2 base harness does not import form types. Consumed in order. */
  formResults?: readonly ExtensionFormResult[];
  sessionManager?: SessionManager;
}

export interface FeatureHarness extends Harness {
  feature: FeatureModule;
  manifest?: FeatureManifest;
  approvalRequests: ApprovalPromptRequest[];
  /** Added in M3; the M2 base harness does not expose this. */
  formRequests: ExtensionFormRequest[];
  jobEvents: JobEvent[];
  /** Asserts every manifest tool is registered and every manifest settings/entry declaration resolves. */
  assertManifest(): void;
  /** Reads the feature's typed entries on the active branch. Added in M2. */
  readEntries<T>(definition: FeatureSessionEntry<T>): FeatureSessionReadResult<T>;
}

export function createFeatureHarness(options: FeatureHarnessOptions): Promise<FeatureHarness>;
```

The harness loads the feature with extension path `builtin:<id>` (not `<inline:<id>>`), so approval feature trust and `session.read`'s feature-prefix check see the same source as production. A harness that loads an inline copy must not be used to prove trust or session-target behavior; the test fails closed if the source is not a feature id. M2 defines `FeatureHarnessOptionsBase`/`FeatureHarnessBase` without the form members and without importing form types; M3 extends them into the combined interfaces above. The combined interface is the final public shape.

```js
// scripts/check-features.mjs (behavioral contract, not implementation)
// Inputs: manifests/*.json, references.json, settings baseline, feature-entry baseline,
// and AST-scanned ids/keys from the TS registries. This .mjs never imports .ts at runtime.
// Exit 0 only when every rule passes. No network, no reference checkout required.
```

The validator reuses `scripts/lib/ts-scan.mjs` (`openSourceProgram`, `forEachNode`), the same TypeScript-AST pattern as `scripts/check-foundation.mjs`, to read `src/extensions/feature-ids.ts` string literals, `src/extensions/index.ts` `featureModules` ids, and the object-literal keys of `feature-settings-registry.ts` / `feature-session-entries-registry.ts`. Manifests and baselines are JSON read with `readFileSync`; no `.ts` module is imported at runtime.

#### Validation rules

1. `FEATURE_IDS` equals the set of registered feature ids; every `featureModules` entry has `src/<id>/provenance.json`; every manifest has a registry entry; `manifest.feature === id === directory`.
2. `schemaVersion === 1`; `status` is `active|hidden`; `status === "hidden"` exactly when `registration.hidden` is true; `registration.replaceable/hidden` match the registry entry.
3. `origin` is `reference|native`. A `reference` feature has a non-empty `references`; a `native` feature has a non-empty `nativeRationale` and may have no rows. Every row has `repo` in `senpi|oh-my-pi|pi`, a 40-hex `commit`, at least one `paths` entry, a `decision` in the four external labels (`reuse-reference`, `adapt-design`, `rewrite-from-design`, `reject`), `license: "MIT"`, and:
   - `reuse-reference`/`adapt-design`/`rewrite-from-design` have at least one `deviations` entry; `reuse-reference` also has non-empty `adaptedPaths` (every path exists in OpenZen) and a non-empty `attribution`;
   - `reject` has a non-empty `notes`;
   - `commit` equals `references.json` for that repo unless `historical: true`;
   - when `OPENZEN_REFERENCE_ROOT` is set, every non-historical path exists under `<root>/<repo>/<path>` in a checkout at the pinned commit; if the checkout's HEAD differs, the path check is skipped with a warning. When unset, only the path shape is checked; historical rows are never path-checked.
4. `tests` is non-empty and every repo-relative path exists.
5. `settings` paths exist in `scripts/foundation/settings-keys.json`; `sessionEntries` exist in `scripts/foundation/feature-session-entries.json`; every declared tool name is unique across manifests and absent from `BUILTIN_TOOL_APPROVALS`; every declared command is unique; every declared job kind starts with `<id>.` or is `core.`.
6. Every declared tool has `approval` in `read|write|exec` and `target` in the expanded kind set; `read`/`write` may not use `none`.
7. `check-foundation` continues to validate the settings/entry baselines and the built-in tool registry. `check-features` validates the feature declarations; neither duplicates the other.
8. `npm run check` includes `check:features`. A new feature without a manifest fails CI; a manifest without a runtime registration fails the feature harness.

#### How a feature records adopt / adapt / rewrite / reject

- One `FeatureReference` row per evaluated reference. A feature can have several rows for one repo (for example, adapt a job model and reject its JSX widget).
- `decision` is the strongest classification that survives all ten reuse criteria. A row that adapts actual senpi/oh-my-pi code is `reuse-reference`; a row that takes behavior only is `adapt-design`; a row whose implementation is structurally unusable is `rewrite-from-design`; a row that is not used is `reject`. `reuse-openzen` is the separate contract-plan category for changing an existing OpenZen implementation; a feature manifest does not cite OpenZen as an external reference repo.
- `deviations` lists what OpenZen changed: runtime, naming, paths, error copy, UI renderer, approval semantics, or omitted behavior. For `reuse-reference`, `adaptedPaths` names the OpenZen files that contain the adapted code and `attribution` names the `THIRD-PARTY-NOTICES.txt` entry; whole-file copying is not allowed.
- `notes` explains why the decision is right for OpenZen, especially for `reject` and `rewrite-from-design`.
- The manifest is reviewed with the feature. A subsequent commit that changes a reference or a deviation updates the manifest in the same change.

#### Reference matrix

The nine-contract matrix is section 3.0 and appendix A. The per-feature matrix is the set of manifests. The repository pins are `scripts/foundation/references.json`; a feature evaluated at a newer commit either updates the pin or marks its older row `historical: true` with a reason. This keeps one current pin per reference repo and a truthful history per feature.

#### Files to add or change

- Add: `src/extensions/feature-manifest.ts`, `test/suite/feature-harness.ts`, `scripts/check-features.mjs`, `scripts/check-features.test.mjs`, `scripts/foundation/references.json`, each feature's `provenance.json`.
- Change: `scripts/check-foundation.mjs` (feature settings/session-entry baselines; no feature manifest logic), root `package.json` (`check:features`, `check`).
- Change: `AGENTS.md` (provenance rule, feature harness, check command).
- Tests: the validator suite above plus a fixture feature under `test/fixtures/feature/` that registers one tool, one settings namespace, one custom entry, and one job kind; the harness test asserts the manifest against runtime.

#### Compatibility and migration

- Existing `check-foundation` invocations keep working. `check:features` is additive to `npm run check`.
- No feature exists yet; the first feature lands with its manifest and fixture-style harness test. `UPSTREAM.md` remains for pi backports; its existing table is not migrated.
- `OPENZEN_REFERENCE_ROOT` is optional; CI without senpi/oh-my-pi checkouts validates shape and pins, not path existence. A developer with checkouts gets the stronger check.
- No dependency, lockfile, or generated schema change is required by this contract.

#### Risks

- Manifest drift and stale references. Mitigation: commit pin check, optional path check, and the rule that a reference change updates the manifest in the same commit.
- The validator becomes a second CI system. Mitigation: it only reads manifests and existing baselines; it does not execute features. The feature harness executes one feature through the existing faux-provider session.
- Reference checkouts are not available in CI. Mitigation: path existence is opt-in via `OPENZEN_REFERENCE_ROOT`; the commit/path shape and baselines are always checked.
- A feature copies a reference file wholesale. Mitigation: review rule plus `deviations`; the plan forbids whole-file copying, and any reused code must be adapted to OpenZen types, paths, naming, and error semantics.

## 4. Cross-Contract Decisions

### 4.1 Naming

| Thing | Rule | Example |
|---|---|---|
| Feature id / directory | kebab-case, unique, not reserved | `src/task/`, `src/auto-commit/` |
| Feature registry entry | `FeatureModule.id` equals the directory | `{ id: "task", factory: taskExtension }` |
| Settings namespace | `features.<feature-id>`; keys camelCase | `features.task.maxConcurrent` |
| Custom entry type | `<feature-id>.<entry-name>`; core uses `core.*` | `task.run`, `core.job` |
| Job kind | `<feature-id>.<job-kind>`; core uses `core.*` | `task.subagent` |
| Tool name | snake_case, globally unique; feature manifest declares it | `task`, `web_fetch` |
| Command name | kebab-case without leading slash | `task-cancel` |
| Label / session name | Existing session API; no feature prefix | `task:run-42` (label value only) |
| Reference manifest | `src/<feature>/provenance.json` | — |
| Reference pin file | `scripts/foundation/references.json` | — |
| UI prompt kind | `select`, `confirm`, `input`, `editor`, `form`, `custom` | `form` |
| Error codes | snake_case strings in `toolErrorResult` | `permission_denied`, `job_timeout`, `job_result_too_large` |

### 4.2 Error semantics

| Surface | Success | Failure | Never |
|---|---|---|---|
| Tool execution | `AgentToolResult` with `content`/`details` | Throw a coded error or return `isError: true`; approval denials are `permission_denied` with a source; cancellation is `tool_cancelled` | Return a plain text error without `isError`, or swallow an approval denial |
| Approval | `allow` with a source (`mode`, `grant`, `user`, `default`) | `deny` with a source (`tool`, `user`, `setup`, `restriction`, `safety`, `headless`) | Prompt when no approval-capable UI exists; allow after setup failure for write/exec/external reads |
| Form | `submitted` with values | `cancelled` with `user`/`abort`/`timeout`; `unavailable` with `headless`/`host_unsupported` | Hang, throw for a missing host, or return partial required values |
| Settings read | Effective merged value | Invalid known leaf pruned with a warning; whole-file parse failure quarantined | Echo a value in a warning; throw on user data |
| Settings write | `saved` | `conflict`, `readonly`, `invalid`, `failed` | Silently drop a concurrent write |
| Session entry read | `{entries, issues}` | Per-entry issue (`schema`, `migration`, `version`), entry skipped | Throw for one bad entry; read another branch |
| Session entry append | Entry id | Throws on invalid data (programmer error) | Write an unvalidated typed entry |
| Job | `completed` with a `JobResult` | `failed` with `{message, code?}`, `cancelled`, or `lost` | Reject `wait()` for a normal failed/cancelled job |
| Job start/cancel | Handle / boolean | `JobDisposedError` after dispose | Leak a run after session shutdown |
| Feature validation | Exit 0 | Named problem kinds and paths, exit 1 | Require network or a reference checkout |

### 4.3 Versioning

| Format | Current | New | Migration |
|---|---|---|---|
| Extension API | `CURRENT_EXTENSION_API_VERSION = 1` | stays 1 | Additive context/API fields only; no existing extension-facing signature changes. `form` is host-side. |
| Settings file | `CURRENT_SETTINGS_VERSION = 1` | **2** | `migrateSettings(settings, fromVersion)`; v1→v2 adds no core keys; feature migrations keyed by global version; `.bak` before rewrite. |
| Session file | `CURRENT_SESSION_VERSION = 3` | stays 3 | No new entry tags; `CustomEntry` gains optional `schemaVersion`; `CustomMessageEntry` is unchanged. |
| Feature custom entry | none | per-type `version` (start at 1) | Absent version = 0; contiguous migrations; baseline `feature-session-entries.json`. |
| Core job record | none | `core.job` version 1 | Same custom-entry mechanism; running/queued records restore as `lost`. |
| Feature manifest | none | `schemaVersion: 1` | Validator accepts only 1; a subsequent shape bumps the schema and the validator. |
| Reference pins | none | `version: 1` | Commit pins update with a reviewed change; feature rows may mark `historical: true`. |
| Feature settings namespace | none | each definition has a current schema | Shape hash baseline; type changes require a retirement + migration. |

### 4.4 Baseline and generated-file updates

- `scripts/foundation/settings-keys.json`: every new `features.*` key is accepted with `--accept-new --reason "..."`. A type change needs `settings-retirements.json` (`typeChange: true`) plus a migration name from `FEATURE_SETTINGS`. A removal needs `{from, to: null}` and a deleting migration; `--update` only shrinks after the retirement exists.
- `scripts/foundation/session-entries.json`: unchanged, because no core entry tag or file version changes.
- `scripts/foundation/feature-session-entries.json`: new baseline for feature custom types and `core.job`; new types require `--accept-new --reason`; version changes require a migration name; removals require a `retired` row.
- `schemas/settings.schema.json`: regenerated with `npm --prefix packages/coding-agent run generate:schemas`; `check:schemas` fails if it is stale.
- `scripts/foundation/references.json`: updated when a reference repository is re-scanned; a feature that cites an older commit sets `historical: true` and states why.
- `THIRD-PARTY-NOTICES.txt`: add attribution for the two `reuse-reference` adaptations (oh-my-pi approval-target URL classifier; oh-my-pi form field validation). `reuse-openzen`, `adapt-design`, and `rewrite-from-design` do not add a notice. Every manifest still records the MIT license and reference commit.
- `package.json`: `check:features` added to the `check` chain after `check:foundation`; no other script changes.

### 4.5 Windows behavior

| Concern | Rule |
|---|---|
| Path canonicalization | Reuse `PathBoundary` and `normalizePath`; case-fold comparisons on Windows; symlink/junction resolution through the existing path identity code. |
| Path grants | A file grant covers the canonical path; a folder grant covers direct children; a tree grant covers the subtree. Windows case variants test the same grant. |
| Network URLs | Canonicalize with the WHATWG `URL`; lowercase host; drop fragments; reject userinfo; do not apply Windows path rules to URLs. |
| Settings/session writes | Existing lock + atomic rename behavior; no new direct `writeFile` in feature code. |
| Line endings | Form multi-line values normalize `\r\n` to `\n` at the host boundary; session JSONL remains LF-only. |
| Terminal width | Form labels/descriptions use the existing `Text`/width helpers; no byte-length truncation. |
| Job IDs | `crypto.randomUUID()`; no path or PID-derived ids. |
| Tests | Every path/URL grant test runs with Windows path separators and casing; no test assumes a POSIX root. |

### 4.6 Security boundaries

- Approval is the only gate for tool calls. A job's `executeTool`, a nested `ctx.executeTool`, and a subagent's child session all pass through their own gate. A grant is session-scoped and capability-pinned.
- Audit records never contain arguments, paths, commands, URLs, task text, or form values; they contain digests and metadata only.
- Form secret values are returned to the caller; they must not be placed in a tool result, a session entry, a job summary, or a log.
- Feature settings may contain credentials only if the feature explicitly marks the field; the settings warning formatter never echoes values. A credential-like value in a feature setting is the feature's responsibility, not a core redaction layer.
- A reference path is read-only; `check-features` never executes reference code.

---

## 5. Implementation Order

Each milestone leaves the tree buildable and the named contracts testable. No milestone starts with a partial contract that another milestone replaces.

### M1: Frozen shapes, registry, approval targets, provenance

**Contracts:** 1, 2, 4, 9 (manifest/validator only for 9). Contract 3 is not part of M1; its type declaration and runtime binding land together in M2.

**Tasks:**

- [ ] Add `FeatureModule`, `FEATURE_IDS`, `featureModules`, and the composed `builtInExtensions` in `src/extensions/index.ts`; move nothing else.
- [ ] Add `src/extensions/feature-ids.ts`, `src/extensions/feature-manifest.ts`, and `scripts/foundation/references.json`.
- [ ] Add the TypeScript-AST/JSON validator `scripts/check-features.mjs` and its test; it must not import `.ts` at runtime. Add `check:features` to `package.json` and `check`.
- [ ] Contract 4 in full: expand `ApprovalTarget`/`ApprovalTargetKind`, `deriveApprovalTargets`, `isApprovalTarget`, gate canonicalization/boundary, resolver input, grant cache, audit digest, the `FeatureTrust` injection seam, and the foundation target-kind list. Types and runtime semantics land in the same milestone.
- [ ] Update `AGENTS.md` (product position, feature directories, registry, provenance, check command) and `UPSTREAM.md` (pi-backport scope only).
- [ ] Add the approval tests named in 3.4, using an explicit `FeatureTrust` in tests; do not rely on a global mock.

**Acceptance criteria:**

- `npm run check` passes, including `check:features`, `check:schemas`, and the expanded `check:foundation` target kinds.
- `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/extensions/feature-registry.test.ts test/approval/approval-network.test.ts test/approval/approval-session-subagent.test.ts test/approval/feature-trust.test.ts` passes from `packages/coding-agent`.
- `node --test scripts/check-features.test.mjs` passes from the repository root.
- The approval matrix in 3.4 has a test for every row, including `session.read` own/other/customType denials and the `FeatureTrust` boundary.
- Existing path/command/direct-tool approval behavior is unchanged.
- No `test/suite/feature-harness.ts` exists yet; M1 tests use direct definitions and an injected trust set.

### M2: Runtime capabilities and feature harness

**Contracts:** 8, 7, 3, 6 (in that dependency order), plus the contract-9 harness base.

**Tasks:**

- [ ] Contract 8: add `FeatureSessionEntry` types, `readFeatureSessionEntries`, `feature-session-entries-registry.ts`, `CustomEntry.schemaVersion`, `appendCustomEntry` options, `core.job` definition, and the feature entry baseline.
- [ ] Contract 7: add `src/core/jobs/{types,registry,errors}.ts`; bind `ctx.jobs`, create/dispose/restore in `AgentSession`; append/update `core.job` records.
- [ ] Contract 3: add `agentDir`, `settings`, `jobs`, `session` to `ExtensionContext`; add `ExtensionSessionContext`; bind new actions in runner/AgentSession; update hand-built contexts.
- [ ] Contract 6: add `feature-settings.ts` and `feature-settings-registry.ts`, the `features` schema, settings version 2, `migrateSettings(settings, fromVersion)`, `getFeatureSettings`/`setFeatureSettings`, API actions, and baseline handling.
- [ ] Contract 9 harness base: add `test/suite/feature-harness.ts` with `FeatureHarnessOptions` (`feature`, `manifest`, `featureTrust`, models/settings/approval/session), `FeatureHarness` (`approvalRequests`, `jobEvents`, `readEntries`, `assertManifest`), and a fixture feature under `test/fixtures/feature/`. Do not add form capture yet.
- [ ] Add the session, jobs, and settings tests named in their contract sections.
- [ ] Update `test/suite/harness.ts` and `test/utilities.ts` for the new context fields; ensure every hand-built context compiles.

**Acceptance criteria:**

- `npm run check` passes; `check:foundation` passes with the accepted feature settings/entry baselines.
- `test/session/feature-session-branch.test.ts` proves branch isolation and fork copy.
- `test/jobs/session-restore.test.ts` proves `lost` restore and session-shutdown cancellation.
- `test/feature-settings-concurrency.test.ts` proves different-feature persistence and same-feature conflict.
- `test/suite/feature-harness.test.ts` loads a fixture feature with `builtin:<fixture-id>` and an injected `featureTrust`, asserts its manifest, appends a typed entry, starts/cancels a job, and reads a feature setting.
- M2 has no form capture; `ExtensionFormRequest`/`ExtensionFormResult` are not imported by the harness yet.

### M3: UI form and end-to-end hardening

**Contracts:** 5 plus cross-contract integration.

**Tasks:**

- [ ] Add form types and `ExtensionUIContext.form`; update no-op, TUI, RPC, and test contexts.
- [ ] Add `ExtensionFormComponent` and `showExtensionForm`; add `set_ui_support` and the RPC form request/response.
- [ ] Add the form tests named in 3.5 and the widget placement test.
- [ ] Extend the feature harness to script forms and assert the manifest against runtime registrations.
- [ ] Run the full targeted foundation suite and `npm run check`; fix all warnings/infos, not just errors.
- [ ] Finalize `AGENTS.md` references and the reference matrix appendix.

**Acceptance criteria:**

- TUI, RPC, print, and json each have a form test for submit, cancel, timeout, and unavailable.
- A headless form never blocks; an undeclared RPC client gets `host_unsupported`.
- The feature harness end-to-end test covers one tool call that uses a form, a typed entry, a job, a feature setting, and an approval target.
- `npm run check` passes with full output; targeted tests pass; no real provider key or paid token is used.
- No `any`, no inline import, no new dependency, no lockfile change, no generated-file drift.

---

## 6. Do Now

These are not optional conventions for a subsequent feature; they are the foundation's final shape and must land before the first feature implementation.

1. **Keep `src/<feature>/`** as the feature directory; do not create a `features/` group. Register every feature in `src/extensions/index.ts` as a `FeatureModule`.
2. **Add `provenance.json` and `check:features` before the first feature.** A feature without a manifest does not land.
3. **Freeze `ToolDefinition` now.** Add no OMP/senpi runtime fields; expand only `ApprovalTarget`/`ApprovalTargetKind`. The wrapper and agent loop do not change.
4. **Add `agentDir`, `settings`, `jobs`, and `session` to `ExtensionContext` now.** Do not make feature tools reach into `AgentSession` or `SettingsManager` directly.
5. **Add `network`, `session`, `ui`, and `subagent` targets now**, with the resolver, grant, audit, and guard updates in the same M1 contract implementation. Do not ship a target type the gate does not understand.
6. **Add the built-in-feature trust rule now.** A first-party feature tool whose id is in `FEATURE_IDS` has an authoritative declared tier; a builtin infrastructure tool, a third-party extension, and any tool outside `FEATURE_IDS` stays a hint (effectively `exec`).
7. **Make `form` required now.** A host that cannot draw a form returns `unavailable`; no feature detects or falls back at call time.
8. **Add the `features` settings namespace and settings version 2 now.** Do not add feature settings as arbitrary top-level keys or a dynamic blob.
9. **Add the job registry now.** The Task feature must not invent its own background-job lifecycle.
10. **Add per-customType `schemaVersion` and the branch-isolated read helper now.** Do not defer typed session state to the first feature.
11. **Add the feature harness and reference pins now.** A feature's tests must be able to assert its manifest against runtime.
12. **Update `AGENTS.md` and `UPSTREAM.md` scope now.** Feature provenance goes in manifests; `UPSTREAM.md` remains the pi backport ledger.
13. **Add the baseline files and retirement rules now.** A new feature setting or custom type is accepted with a reason and a migration, not silently.
14. **Keep the single approval gate.** No feature-specific approval branch in `core/`, no second permission engine, no OMP/senpi compatibility package.

---

## 7. Rejected Alternatives

### 7.1 OMP/senpi compatibility layer or adapter package

Rejected. The task forbids an OMP compatibility layer, adapter package, vendor directory, or glue layer. The contracts serve OpenZen features. Importing senpi/OMP packages would add Bun/JSX/native/SQLite dependencies, duplicate identities, and turn every reference quirk into a supported API.

### 7.2 Adopting oh-my-pi `AgentTool` as the public tool contract

Rejected. Its `execute` is `this`-bound and context-dependent (`O1:1187-1194`), its context is nearly empty (`O1:1172-1185`), and most fields (`openArgStream`, `speculation`, `interruptible`, `matcher*`, `loadMode`, `docTopics`) are OMP loop/UI features. OpenZen's `ToolDefinition` already carries the approval, target, loadout, and renderer contracts features need. Adopting it would rewrite the wrapper and agent loop for no feature benefit. Individual behavior (target derivation, approval details) is mapped, not the interface.

### 7.3 Replacing the approval gate with senpi's permission system

Rejected. senpi's engine has `Action/Rule/Request` string patterns, presets, a JSONL store, and a parser registry (`S3` `types.ts:1-52`; `storage.ts:33-76`). It is a second policy engine with different semantics (last-match-wins, `ask`/`always`/`reject`) and would replace OpenZen's tier resolver, grant cache, audit, and foundation guard. OpenZen keeps its gate and adds structured targets; a feature that needs finer granularity returns more targets from its hook. senpi's target-as-permission-class idea is adapted only as `ApprovalTarget.kind`.

### 7.4 oh-my-pi's `always-ask-cached` mode and SQLite approval cache

Rejected. The cache is SQLite (`O3` `approval-cache.ts:1-86`), and the task fixes no SQLite. A persistent approval DB also adds a second durable policy surface beside settings at a time when OpenZen's grants are deliberately session-only. OpenZen keeps `always-ask`, `write`, `yolo` and session grants. If persistent grants are required, they must be a versioned, non-SQLite store and a separate contract; this plan does not promise that seam.

### 7.5 oh-my-pi's HTML `formDialog`

Rejected. It requires an HTML parser (`O4` `parse.ts:165`), a full HTML renderer/JSX (`O6` `html-form.tsx`), notes/images/swipe cards, and an optional method that vanishes in headless hosts (`O2:426-435`; noop context omits it). OpenZen needs a small structured field form that every mode can answer or explicitly mark unavailable. The field validation rules (required/min/max/length/email/url/pattern) and idle-reset timeout are adapted; the HTML transport is not.

### 7.6 Optional `form` with feature-level fallback

Rejected. An optional method hides which hosts can draw a form and forces every caller to feature-detect and fall back to field-by-field dialogs. OpenZen makes `form` required and returns a tagged `unavailable` result. This is a final host contract; it is not a migration to an optional method.

### 7.7 Dynamic `ToolApproval` functions

Rejected. OMP lets a tool compute its tier from args and context (`O1:1146-1166`). In OpenZen, the approval gate must be able to describe and audit a call without executing tool-owned code twice, and remote/SDK descriptors cannot carry a function. Static tiers plus per-call `approvalCacheTargets`/`approvalRestrictionPaths` cover the features in scope; a tool that can mutate external state declares `exec`.

### 7.8 String approval target keys

Rejected. OMP's cache keys are opaque strings (`O3` `approval-cache.ts:20`; `approval-targets.ts:77-100`). OpenZen's structured targets are type-checked, can be canonicalized per kind, can be compared after a prompt, and can be audited by kind. A string key cannot distinguish a host grant from a URL grant or a task grant from an agent grant.

### 7.9 Feature settings as a dynamic `Record<string, unknown>` blob

Rejected. A dynamic blob would bypass the settings shape baseline, TypeBox validation, per-feature type inference, and the schema generator. The fixed `features` object with one schema per registered namespace keeps all four.

### 7.10 Top-level feature settings keys

Rejected. A feature named `theme`, `approvalMode`, or `defaultModel` would collide with core settings. The `features.<namespace>` namespace makes ownership explicit and lets `additionalProperties: false` report an unregistered feature.

### 7.11 Session file version 4 or new custom entry tags

Rejected. The session file format does not need to change: `schemaVersion` is an optional field on the existing `custom`/`custom_message` tags. Bumping the file version would make older builds read-only and add a migration without a format change. Per-customType versions belong in the feature entry baseline, not in `SESSION_ENTRY_INTRODUCED_IN`.

### 7.12 Deferring the job registry to the Task feature

Rejected. The lifecycle, cancellation, event, liveness, and restore semantics are generic. Deferring them would make the Task feature invent a registry, then force a second contract change when a second job-producing feature appears. The registry is implemented now; Task supplies a `JobSpec` runner.

### 7.13 A shared `src/features/` directory

Rejected. The decision is recorded in `AGENTS.md:45` and section 1.3: one top-level directory per feature, with infrastructure extensions in `src/extensions/`. A `features/` group would add a move, a second convention, and no contract benefit. This is decided, not an open question.

### 7.14 oh-my-pi `activeLeafId` off-branch entries now

Rejected. OMP needs `activeLeafId` because background results can be appended off the active branch (`O7` `session-entries.ts:140-155,483-500`). OpenZen's foundation appends to the current leaf; the branch-isolated read helper covers the feature need. Adding a leaf pointer without an off-branch writer would create a second source of truth for the leaf.

### 7.15 Prompting for UI interaction

Rejected. A `ui` target is classified in the workspace boundary and is auto-allowed. Asking the user for permission to show the user a question is circular; the UI itself is the consent surface. The audit still records that the tool interacted with the UI.

### 7.16 Subagent spawning as `write`

Rejected as the default. A subagent is autonomous work with its own tools and model spend; OMP's Task tool declares `exec` (`O9` `task/index.ts:722`). OpenZen keeps `subagent` at `exec`, with an agent-scoped session grant for repeated spawns. Open question 1 asks the user to confirm this default.

### 7.17 Command prefix grants

Rejected. OpenZen matches commands exactly (`src/core/extensions/types.ts:585-587`; `src/core/approval-cache.ts:5-10`). Prefix matching would let a grant for `git status` cover `git status && rm -rf`. A tool that needs finer command analysis must return multiple exact command targets.

### 7.18 Whole-file copying from references

Rejected. Every reused implementation must be adapted to OpenZen types, paths, naming, UI renderers, and error semantics. The manifest's `deviations` records the adaptation; `THIRD-PARTY-NOTICES.txt` records attribution when code is copied. Design-only adaptation does not copy code.

---

## 8. Open Questions for the User

Each question has a default already reflected in the final contracts. If the user chooses the alternative, the named parts change before the first feature lands; nothing else in the plan changes. The reviewer recommends accepting all six defaults; they stay listed only for explicit owner confirmation. The feature directory is not a question: `packages/coding-agent/src/<feature>/` is decided and recorded in `AGENTS.md`.

1. **Subagent spawn tier.** Default: `exec` (prompt in `always-ask` and `write`; yolo or an agent-scoped session grant allows). Alternative: `write` (auto-allowed in `write` mode). `exec` matches OMP's Task tool (`O9` `task/index.ts:722`) and the autonomy/cost risk. Changing to `write` changes the resolver matrix row 17 and the Task feature's default UX.
2. **Network read default.** Default: every network read is `external` and prompts in `always-ask`, even for public HTTPS hosts. Alternative: auto-allow public hosts using an OMP-style public/private classifier (`O3` `approval-targets.ts:36-65`) and prompt only for private/intranet hosts. The alternative changes the resolver boundary rule and the network test matrix; it does not change the target type.
3. **Session metadata writes.** Default: `session` name/label writes are `write` tier, so `always-ask` prompts and `write` mode allows. Alternative: auto-allow metadata writes as workspace-local, non-destructive state. The alternative changes the `session` boundary/tier handling and rows 13-15 of the approval matrix. `session.read` is not part of this question: it is restricted to the feature's own `customType`.
4. **Form timeout default.** Default: a timeout cancels (`cancelled/timeout`); `timeoutAction: "submit"` opts into submitting valid current values. Alternative: default to submit-current-values like OMP (`O4` `ui/forms/html-form/model.ts:632-635`). The alternative changes only the default and the timeout tests; the result type is unchanged.
5. **Job persistence and restart.** Default: jobs are process-local; a running job restored from `core.job` is `lost`, and Task may add revival. Alternative: make durable job revival part of the foundation, which requires a persisted input/run specification and a resume policy. The alternative expands contract 7 and the Task feature; the registry interface already exposes `restore()`.
6. **Reference path verification in CI.** Default: `check-features` validates manifest shape, commits, baselines, and test paths; when `OPENZEN_REFERENCE_ROOT` is set locally it also verifies cited reference paths. Alternative: vendor or fetch senpi/oh-my-pi checkouts in CI and always verify paths. The alternative adds a supply-chain/network dependency to `npm run check`; the default keeps CI hermetic.

---

## 9. Estimated Diff Surface

### 9.1 New source and script files

| Path | Purpose | Contract |
|---|---|---|
| `packages/coding-agent/src/extensions/feature-ids.ts` | Pure feature id set imported by approval trust | 1, 4 |
| `packages/coding-agent/src/extensions/feature-manifest.ts` | Type-only manifest/reference shape | 1, 9 |
| `packages/coding-agent/src/core/feature-settings.ts` | Feature settings types, definition helper, migrations, read helper | 6 |
| `packages/coding-agent/src/core/feature-settings-registry.ts` | Imports feature settings modules; exports `FEATURE_SETTINGS`/`FeatureSettings` | 6 |
| `packages/coding-agent/src/core/feature-session-entries.ts` | Typed entry types, read helper, `core.job` definition | 7, 8 |
| `packages/coding-agent/src/core/feature-session-entries-registry.ts` | Imports feature session modules; exports `FEATURE_SESSION_ENTRIES` | 8 |
| `packages/coding-agent/src/core/jobs/types.ts` | Job types, events, liveness, record | 7 |
| `packages/coding-agent/src/core/jobs/registry.ts` | Session-scoped registry implementation | 7 |
| `packages/coding-agent/src/core/jobs/errors.ts` | Wait/dispose/result-size errors | 7 |
| `packages/coding-agent/src/core/network-target.ts` | URL canonicalization and public/private classification | 4 |
| `packages/coding-agent/src/modes/interactive/components/extension-form.ts` | TUI form component | 5 |
| `packages/coding-agent/test/suite/feature-harness.ts` | Feature test harness and manifest assertion | 9 |
| `scripts/check-features.mjs` | Feature provenance/declaration validator; TypeScript AST + JSON, no runtime `.ts` import | 1, 9 |
| `scripts/foundation/references.json` | Reference repository pins | 9 |
| `scripts/foundation/feature-session-entries.json` | Feature custom-entry baseline | 8 |

### 9.2 Modified source files

| Path | Change | Contract |
|---|---|---|
| `packages/coding-agent/src/extensions/index.ts` | `FeatureModule`, `FEATURE_IDS` import/assertion, `featureModules`, composed `builtInExtensions` | 1, 4 |
| `packages/coding-agent/src/core/extensions/types.ts` | Target union, context capabilities, session facade, form types, API methods | 2, 3, 4, 5, 6, 8 |
| `packages/coding-agent/src/core/extensions/runner.ts` | Context fields/defaults, form no-op/wrap, API binding | 3, 5, 6, 7 |
| `packages/coding-agent/src/core/extensions/loader.ts` | Bind feature settings API actions | 6 |
| `packages/coding-agent/src/core/agent-session.ts` | Context actions, session facade, job registry lifecycle/restore, `core.job` records | 3, 6, 7, 8 |
| `packages/coding-agent/src/core/approval.ts` | Target derivation, validation, feature trust, boundary resolver input | 4 |
| `packages/coding-agent/src/core/approval-wrapper.ts` | Network canonicalization, boundary, target equality, grants | 4 |
| `packages/coding-agent/src/core/approval-cache.ts` | Network/session/subagent grant types and matching | 4 |
| `packages/coding-agent/src/core/audit.ts` | Target digest descriptors | 4 |
| `packages/coding-agent/src/core/settings-schema.ts` | `features`, version 2, `Settings` override | 6 |
| `packages/coding-agent/src/core/settings-manager.ts` | Versioned migration, feature get/set, nested mark | 6 |
| `packages/coding-agent/src/core/session-manager.ts` | `schemaVersion` on custom entries, append options | 8 |
| `packages/coding-agent/src/core/session-versions.ts` | Comment only; file version stays 3 | 8 |
| `packages/coding-agent/src/core/tools/tool-definition-wrapper.ts` | Metadata type only; copy logic unchanged | 2 |
| `packages/coding-agent/src/modes/interactive/interactive-mode.ts` | `showExtensionForm`, context `form` | 5 |
| `packages/coding-agent/src/modes/interactive/components/index.ts` | Export form component | 5 |
| `packages/coding-agent/src/modes/rpc/rpc-types.ts` | `set_ui_support`, form request/response/state | 5 |
| `packages/coding-agent/src/modes/rpc/rpc-mode.ts` | RPC form capability and handler | 5 |
| `packages/coding-agent/test/suite/harness.ts` | Scripted form context | 5, 9 |
| `scripts/check-foundation.mjs` | Allowed target kinds, feature settings/entry baselines/migration names | 4, 6, 8 |
| `package.json` | `check:features` and `check` chain | 1, 9 |
| `AGENTS.md` | Product position, feature directory/registry/provenance/harness rules | 1, 9 |
| `UPSTREAM.md` | Scope: pi backports only | 1, 9 |

### 9.3 Generated and reviewed data

| Path | Change |
|---|---|
| `packages/coding-agent/schemas/settings.schema.json` | Regenerated with `features` and version 2 |
| `scripts/foundation/settings-keys.json` | New `features.*` keys, accepted with reasons |
| `scripts/foundation/settings-retirements.json` | Only if an existing key changes/retires; likely unchanged at first landing |
| `scripts/foundation/feature-session-entries.json` | New baseline with `core.job` |
| `THIRD-PARTY-NOTICES.txt` | Add attribution for the two `reuse-reference` adaptations (oh-my-pi URL classifier and form validation); no notice for design-only adaptation |

### 9.4 Tests

New or expanded test files, approximately 22:

- Approval: `approval-network.test.ts`, `approval-session-subagent.test.ts`, `feature-trust.test.ts`; expand `approval-resolver.test.ts`, `approval-grants.test.ts`, `approval-wrapper.test.ts`, `approval-metadata.test.ts`, `audit.test.ts`, `bypass-matrix.test.ts`.
- Extensions/context: `feature-registry.test.ts`, `context-capabilities.test.ts`, `session-facade.test.ts`, `tool-contract.test.ts`.
- Settings: `feature-settings.test.ts`, `feature-settings-migration.test.ts`, `feature-settings-concurrency.test.ts`.
- Session: `feature-session-entries.test.ts`, `feature-session-branch.test.ts`, `feature-session-migration.test.ts`, `feature-session-invalid.test.ts`.
- Jobs: `jobs/registry.test.ts`, `jobs/cancellation.test.ts`, `jobs/events-liveness.test.ts`, `jobs/session-restore.test.ts`, `jobs/context.test.ts`, `suite/jobs-harness.test.ts`.
- UI: `extension-form.test.ts`, `rpc-form.test.ts`, expand `interactive-mode-extension-dialogs.test.ts`, `widget-host-placement.test.ts`.
- Provenance/harness: `suite/feature-harness.test.ts`, `scripts/check-features.test.mjs`, expand `scripts/check-foundation.test.mjs`.

No test uses a real provider, key, or paid token. Approval/job/session tests use the faux provider and the suite harness.

### 9.5 Core impact

- Core changes: yes, four bounded areas: extension context/types, approval target/trust, settings schema/manager, session entry shape plus the new jobs module.
- No rewrite of `agent-session.ts` lifecycle, RPC/session transport, persistence (session storage/locking), identity, or the extension loader's discovery/import logic.
- Approval, persistence, and identity guarantees remain: the single gate still wraps every registry tool; session files remain append-only v3; settings writes keep the lock/conflict/quarantine behavior; identity/branding is untouched.
- No new dependency, no lockfile change, no native addon, no SQLite, no second TUI, no JSX.
- No time estimate is given; the diff surface is the file/test count above.

---

## Appendix A: Reference Matrix

Every row names the repository and commit exactly; a path is relative to that repository root and expands to the full path in the corresponding contract citation and the ledger in 2.2. The matrix is the review summary, not a replacement for the cited path.

| Contract | Reference | Path at commit | Decision | What OpenZen takes |
|---|---|---|---|---|
| 1 | senpi `0ed4b06a` | `packages/coding-agent/src/core/extensions/builtin/index.ts:63-165` | adapt-design | `id/factory/replaceable/hidden` registry metadata and load-order discipline; no `requires`/selection algorithm. |
| 1 | senpi `0ed4b06a` | `changes/unreleased/README.md`; `packages/coding-agent/src/core/extensions/changes.md` | reject (format), adapt (discipline) | Exact reference paths, deviations, and why-not-reuse recorded in a manifest; no four-heading merge tracker. |
| 1 | oh-my-pi `8113bb78` | `packages/coding-agent/src/extensibility/inventory/types.ts:14-89` | reject | No feature manifest; inventory records extensions, not feature provenance. |
| 2 | oh-my-pi `8113bb78` | `packages/agent/src/types.ts:1216-1366`; `packages/ai/src/types.ts:1844-1880` | reject (interface), adapt (selected fields) | Target derivation and approval-detail lessons; no `AgentTool` wholesale, no `openArgStream`/speculation/interruptible. |
| 2 | senpi `0ed4b06a` | `packages/coding-agent/src/core/extensions/types.ts:1242-1397` | adapt-design | Keep prompt snippets/guidelines, exposure, namespace, annotations, executionMode, prepareLoadout; reject search/kernel/placement fields. |
| 2 | pi `b9aae359` | `packages/coding-agent/src/core/extensions/types.ts:605`; `packages/agent/src/types.ts:478` | reuse-openzen | OpenZen's inherited ToolDefinition/AgentTool shape; add only approval target kinds. |
| 3 | senpi `0ed4b06a` | `packages/coding-agent/src/core/extensions/types.ts:604-963` | adapt-design | `agentDir` and a generic session/job seam; reject offload/reportToolResult/issuedByModel/promptSurface. |
| 3 | oh-my-pi `8113bb78` | `packages/coding-agent/src/extensibility/extensions/types.ts:854-871`; `session/async-job-views.ts:1-120` | adapt-design | Session-scoped job read/cancel capability; no process-global manager. |
| 3 | OpenZen `cfd7e4a` | `src/core/extensions/types.ts:354-424`; `src/core/extensions/runner.ts:896-1007` | reuse-openzen | Existing `ExtensionContext`/`ExtensionToolContext`; add capabilities and the session facade. |
| 4 | senpi `0ed4b06a` | `builtin/permission-system/types.ts:1-52`; `parsers.ts:257-315`; `storage.ts:33-76` | reject | No replacement policy engine, presets, JSONL approvals, or parser registry. |
| 4 | oh-my-pi `8113bb78` | `tools/approval.ts:37-200`; `approval-targets.ts:36-100`; `approval-cache.ts:19-120` | reuse-reference (URL classifier), reject (SQLite/string keys/cached mode) | Public/private URL classification adapted to `network-target.ts`; canonical URL keys and method-aware grants are OpenZen-native; keep structured targets and in-memory grants. |
| 4 | oh-my-pi `8113bb78` | `task/index.ts:712-735` | adapt-design | Subagent spawn is `exec` with formatted details; confirm the tier choice. |
| 4 | OpenZen `cfd7e4a` | `src/core/approval.ts`; `approval-wrapper.ts`; `approval-cache.ts`; `audit.ts` | reuse-openzen | Keep the resolver, single gate, grants, and audit; extend targets, boundary, trust, and digests. |
| 5 | senpi `0ed4b06a` | `packages/coding-agent/src/core/extensions/types.ts:248-319`; `ask-user/tool.ts:337,353-365` | adapt-design | Structured fields, status/cancel semantics, idle-reset timeout, explicit unavailable in headless. |
| 5 | oh-my-pi `8113bb78` | `tools/html-form/parse.ts:13-105`; `data.ts:95-145`; `ui/forms/html-form/model.ts:613-635` | reuse-reference (validation), reject (HTML) | Required/min/max/length/email/url/pattern validation adapted to OpenZen fields; no HTML, notes, images, or swipe cards. |
| 5 | oh-my-pi `8113bb78` | `ui/tools/contract.ts:59-125`; `extensibility/extensions/types.ts:1139-1151` | reject (presenter) | OpenZen keeps its own `Component` renderer contract; no JSX presenter. |
| 6 | oh-my-pi `8113bb78` | `config/registry.ts:90-197,887`; `config/all-settings.ts:51-104` | adapt-design | Per-domain settings modules, typed definitions, `validate`/`normalize` ideas; OpenZen keeps TypeBox + baseline. |
| 6 | senpi `0ed4b06a` | `core/settings-manager.ts:1028-1110`; `core/settings-shapes.ts:1-83` | reject | No schema/baseline/namespace; keep OpenZen's stronger validation. |
| 6 | OpenZen `cfd7e4a` | `src/core/settings-schema.ts`; `src/core/settings-manager.ts`; `src/core/config-validation.ts` | reuse-openzen | Keep the schema, manager, validation, and baseline; add the `features` namespace and version 2. |
| 7 | oh-my-pi `8113bb78` | `async/job-manager.ts:69-224,386-1162`; `session/async-job-delivery.ts`; `session/async-job-views.ts` | adapt-design | Status/progress/cancel/result/delivery/liveness semantics; no process-global manager, SQLite, or JSX widgets. |
| 7 | senpi `0ed4b06a` | `core/run-background-jobs.ts:13-78`; `builtin/session-liveness/state.ts:11-31` | adapt-design | Turn-scoped stop and liveness fold ideas; no non-generic bash/eval job type. |
| 8 | oh-my-pi `8113bb78` | `session/session-entries.ts:140-155,314-318,451-461,483-500`; `session-migrations.ts:13-77` | adapt-design | Branch-linked entries and active-leaf caution; OpenZen appends to the current leaf and adds a typed helper. |
| 8 | senpi `0ed4b06a` | `core/session-manager.ts:233,387-426,2690-2702` | adapt-design | Custom entry append shape and startup bookkeeping caution; no per-type version. `CustomMessageEntry` is left unchanged. |
| 8 | OpenZen `cfd7e4a` | `src/core/session-manager.ts:76-208,1526-1537`; `src/core/session-versions.ts` | reuse-openzen | Keep `CustomEntry` and file version 3; add optional `schemaVersion` and the typed helper. |
| 9 | senpi `0ed4b06a` | `changes/unreleased/README.md`; `builtin/index.ts`; `source-info` | adapt-design (discipline), reject (format) | Manifest fields for paths/deviations/why-not-reuse; no change-fragment prose. |
| 9 | oh-my-pi `8113bb78` | `extensibility/inventory/types.ts`; `extensibility/extensions/types.ts:1165`; `config/all-settings.ts` | adapt-design | Central registry import pattern and per-resource `SourceInfo`; no feature manifest exists. |
| 9 | OpenZen `cfd7e4a` | `scripts/check-foundation.mjs`; `test/suite/harness.ts:111-281`; `test/utilities.ts:198-221` | reuse-openzen | Extend the existing baseline guard and faux-provider harness; add `check-features` and `feature-harness`. |

Decision counts: **6 reuse-openzen**, **2 reuse-reference**, **9 adapt-design**, **6 rewrite-from-design**, **6 reject**. Counts are one per contract per decision category; several rows or surfaces in one contract count once.

## Appendix B: Test Ownership Map

| Contract | Primary test files |
|---|---|
| 1 Feature registry/provenance | `test/extensions/feature-registry.test.ts`; `scripts/check-features.test.mjs` |
| 2 Tool contract | `test/extensions/tool-contract.test.ts`; expand `test/approval/approval-metadata.test.ts` |
| 3 Context/facade | `test/extensions/context-capabilities.test.ts`; `test/extensions/session-facade.test.ts` |
| 4 Approval targets | `test/approval/approval-network.test.ts`; `approval-session-subagent.test.ts`; `feature-trust.test.ts`; expand resolver/grant/wrapper/audit/bypass |
| 5 UI form | `test/extension-form.test.ts`; `test/rpc-form.test.ts`; expand `test/interactive-mode-extension-dialogs.test.ts`; `test/widget-host-placement.test.ts` |
| 6 Feature settings | `test/feature-settings.test.ts`; `feature-settings-migration.test.ts`; `feature-settings-concurrency.test.ts`; expand `scripts/check-foundation.test.mjs` |
| 7 Jobs | `test/jobs/registry.test.ts`; `cancellation.test.ts`; `events-liveness.test.ts`; `session-restore.test.ts`; `context.test.ts`; `test/suite/jobs-harness.test.ts` |
| 8 Session entries | `test/session/feature-session-entries.test.ts`; `feature-session-branch.test.ts`; `feature-session-migration.test.ts`; `feature-session-invalid.test.ts` |
| 9 Provenance/harness | `test/suite/feature-harness.test.ts`; `scripts/check-features.test.mjs`; appendix A matrix review |

Every Review Focus item maps to an owner: item 1 to contract 4 feature-trust tests; item 2 to the approval grant matrix; item 3 to contract 5 headless/timeout tests; item 4 to contract 6 concurrency/quarantine tests; item 5 to contract 8 branch tests and contract 7 restore tests.

