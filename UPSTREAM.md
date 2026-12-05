# Upstream

OpenZen is a hard fork of [Pi](https://github.com/earendil-works/pi). It is not a GitHub fork and
does not merge upstream branches; selected changes are copied by hand.

This file is the pi base and backport ledger only. References to senpi or oh-my-pi are recorded in
each feature's `packages/coding-agent/src/<feature>/provenance.json`, not here.

## Base

    repository: https://github.com/earendil-works/pi
    commit:     b9aae35961ad04dac4eba04fd64e66678efe9d12
    tag:        v1.7.0 + 29 commits
    imported:   2026-11-29

The import is a single snapshot. Upstream history is not part of this repository.

## Keeping the reference checkout

Keep a separate clone of upstream and never work in it:

```bash
git clone git@github.com:earendil-works/pi.git ../pi
cd ../pi && git fetch upstream --tags
```

## Backporting

Never merge. Copy a change, then record where it came from.

```bash
cd ../pi
git log --oneline <last-sync-sha>..upstream/main -- packages/ai packages/coding-agent packages/tui
git format-patch -1 <sha> -- packages/ai
cd ../openzen
git am 0001-*.patch   # add "port(upstream <sha>): " to the subject
```

Rules:

- Layers OpenZen does not modify (`packages/ai` providers, model catalog, retries) can take whole
  upstream changes.
- Layers OpenZen changes (`packages/coding-agent`, `packages/tui`) take only specific fixes, applied
  by hand.
- Every ported commit names the upstream SHA: `port(upstream 1acc72ac): ...`.
- After a port, run `npm run check` and `./test.sh`. A port that breaks OpenZen's checks is not
  finished.

## Status

Nothing has been backported yet. The snapshot is the base commit above.

Add a row per port:

| Date | Upstream SHA | What | Local commit |
|------|--------------|------|--------------|
| — | — | initial import | — |

## Divergence from the base

- Removed `packages/chord`, `packages/durable`, `packages/env`, `packages/evals`, `apps/p2`,
  `apps/p2-mac`, `apps/p3`, and the CI workflows, scripts, and TypeScript paths that referenced
  them.
- The published package is `openzen` (from `packages/coding-agent`). The other packages are
  workspace-private and bundled into it, so they are not published.
- Rebranded the app name, config directory, user agent, and attribution headers; see
  THIRD-PARTY-NOTICES.txt.
- Feature URLs (version check, remote model catalog, shared sessions, managed installer, changelog)
  point at `SITE_URL` in `packages/coding-agent/src/config.ts` rather than upstream's site. Each
  degrades gracefully while no site is deployed.
- Internal module names use the `@openzenhq/*` scope and the `pi-` prefix. Only `openzen` is
  published, so those names never reach npm. Extensions may still import the upstream
  `@earendil-works/*` or older `@mariozechner/*` names; the extension module registry maps them to
  the bundled modules. Renaming the internal scope again is a separate, mechanical change; see the
  checklist in the repository notes.
