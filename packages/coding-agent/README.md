<p align="center">
  <img alt="Sidera" src="https://img.shields.io/npm/v/sidera?style=flat-square&logo=npm&logoColor=white" />
</p>

# Sidera

Sidera is a coding agent CLI: it reads, edits, and runs code in your project from the terminal.

It ships complete by default. Provider access, tools, session management, and the terminal UI are
in the box, so getting started takes one install and a login rather than assembling a set of
extensions.

Use it [interactively](docs/usage.md), automate it in [print or JSON mode](docs/cli.md), control it
over [RPC](docs/rpc.md), or build apps with the [TypeScript SDK](docs/sdk.md).

## Getting started

```bash
npm install -g --ignore-scripts sidera
```

Sidera requires Node.js 22.19 or newer. It does not require dependency lifecycle scripts for a
normal npm installation.

Start Sidera in the directory where you want it to work:

```bash
cd /path/to/project
sidera
```

For an AI provider, run `/login` inside Sidera to connect a subscription or API key. Then give it a
task.

Sidera keeps its configuration in `~/.sidera/`, and a project can add its own `.sidera/` directory.

See the [documentation](docs/index.md) for full setup and usage instructions.

## Development

Clone the repository, install its dependencies, and run Sidera from source:

```bash
git clone https://github.com/siderahq/sidera
cd sidera
npm install --ignore-scripts
./sidera-test.sh
```

`sidera-test.sh` can be called from any directory and preserves the caller's working directory.

Before submitting changes, run:

```bash
npm run check
./test.sh
```

Read [CONTRIBUTING.md](https://github.com/siderahq/sidera/blob/main/CONTRIBUTING.md) before opening
an issue or pull request. Read
[AGENTS.md](https://github.com/siderahq/sidera/blob/main/AGENTS.md) for repository-specific
implementation, testing, dependency, and release rules.

## License

MIT. Sidera is derived from [Pi](https://github.com/earendil-works/pi), Copyright Earendil Inc.,
under the MIT license. See
[THIRD-PARTY-NOTICES.txt](https://github.com/siderahq/sidera/blob/main/THIRD-PARTY-NOTICES.txt).
