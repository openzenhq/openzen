# OpenZen

OpenZen is a coding agent CLI: it reads, edits, and runs code in your project from the terminal.

It ships complete by default. Provider access, tools, session management, and the terminal UI are
in the box, so getting started takes one install and a login rather than assembling a set of
extensions.

## Getting started

OpenZen requires Node.js 22.19 or newer.

```bash
npm install -g --ignore-scripts openzen
```

Start it in the directory where you want it to work:

```bash
cd /path/to/project
openzen
```

Run `/login` inside OpenZen to connect a provider subscription or API key, then give it a task.

OpenZen keeps its configuration in `~/.openzen/`, and a project can add its own `.openzen/`
directory.

## Packages

This monorepo builds the `openzen` CLI and the libraries it uses. Only `openzen` is published; the
rest are bundled into it at build time.

| Package | Description |
|---------|-------------|
| **[@earendil-works/pi-telemetry](packages/telemetry)** | Vendor-neutral telemetry contracts, reference adapter, conformance tests, and typed schemas |
| **[@earendil-works/pi-schema](packages/schema)** | JSON schema builders and validation |
| **[@earendil-works/pi-ai](packages/ai)** | Unified multi-provider LLM API (OpenAI, Anthropic, Google, etc.) |
| **[@earendil-works/pi-agent-core](packages/agent)** | Agent runtime with tool calling and state management |
| **[@earendil-works/pi-tui](packages/tui)** | Terminal UI library with differential rendering |
| **[@earendil-works/pi-codemode](packages/codemode)** | Sandboxed JavaScript execution |
| **[@earendil-works/pi-mcp](packages/mcp)** | Model Context Protocol client |
| **[openzen](packages/coding-agent)** | Interactive coding agent CLI |

## Permissions & Containerization

OpenZen does not include a built-in permission system for restricting filesystem, process, network,
or credential access. By default, it runs with the permissions of the user and process that launched
it.

If you need stronger boundaries, containerize or sandbox it. See
[packages/coding-agent/docs/containerization.md](packages/coding-agent/docs/containerization.md) for
three patterns:

- **Gondolin extension**: keep `openzen` and provider auth on the host while routing built-in tools
  and `!` commands into a local Linux micro-VM.
- **Plain Docker**: run the whole `openzen` process in a local container for simple isolation.
- **OpenShell**: run the whole `openzen` process in a policy-controlled sandbox.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines and [AGENTS.md](AGENTS.md) for
project-specific rules (for both humans and agents).

## Development

```bash
npm install --ignore-scripts  # Install all dependencies without running lifecycle scripts
npm run build         # Refresh model data, then build all packages
npm run build:offline # Rebuild using existing model data without network access
npm run check         # Lint, format, and type check
./test.sh             # Run tests (skips LLM-dependent tests without API keys)
./openzen-test.sh      # Run openzen from sources (can be run from any directory)
```

`npm run build` refreshes model data from the providers' catalogs, which needs network access. Use
`npm run build:offline` when the data in `packages/ai/src/providers/data/` is already present.

### Using local packages outside the monorepo

Build every public package into one coherent local artifact set:

```bash
npm run pack:packages -- --out .artifacts/openzen-packages
```

This refreshes model data before building `pi-ai`. To avoid network access when
model data is already hydrated, pass `--offline-model-data`.

Then configure an external project to consume one package and resolve all of
its dependencies from the same artifact set. npm is the default:

```bash
node scripts/use-local-packages.mjs \
  --manifest .artifacts/openzen-packages/manifest.json \
  --consumer ../my-project \
  --package @earendil-works/pi-agent-core
cd ../my-project
npm install --ignore-scripts
```

For a pnpm project, point `--consumer` at the workspace root and pass
`--package-manager pnpm`. Repeat `--package` for each direct dependency. The command updates the
consumer's `package.json` with content-addressed local `file:` references, and writes transitive
overrides to `package.json` for npm or `pnpm-workspace.yaml` for pnpm. Keep the artifact directory
available while installing or updating the consumer, and re-run both commands after changing
source.

## Building standalone binaries from release source

Extract a release source archive and run the same build script used for the official standalone
binaries:

```bash
VERSION="<release-version>"
tar -xzf "openzen-${VERSION}-source.tar.gz"
cd "openzen-${VERSION}"
./scripts/build-binaries.sh --offline-model-data --platform linux-x64 --out "$PWD/out"
```

The archive includes release model data and native prebuilds. `--offline-model-data` uses that model
data without refreshing provider catalogs. The script installs dependencies and builds the
executable with its runtime assets; pass `--skip-install` if dependencies are already provided.

## Supply-chain hardening

We treat npm dependency changes as reviewed code changes.

- Direct external dependencies are pinned to exact versions. Internal workspace packages remain
  version-ranged.
- `.npmrc` sets `save-exact=true` and `min-release-age=2` to avoid same-day dependency releases
  during npm resolution.
- `package-lock.json` is the dependency ground truth.
- `npm run check` verifies pinned direct deps, runtime dependency declarations, native TypeScript
  import compatibility, and the generated coding-agent install lock.
- Local release smoke tests and npm publication use the same tarball packer; npm publishes the
  validated tarballs rather than repacking workspace directories.
- Local release installs, documented npm installs, and `openzen update --self` use `--ignore-scripts`
  where supported.
- CI installs with `npm ci --ignore-scripts`, and a scheduled GitHub workflow runs
  `npm audit --omit=dev` plus `npm audit signatures --omit=dev`.
- Install lock generation has an explicit allowlist for dependency lifecycle scripts; new
  lifecycle-script deps fail checks until reviewed.

## License

MIT. OpenZen is derived from [Pi](https://github.com/earendil-works/pi), Copyright Earendil Inc.,
under the MIT license. See [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
