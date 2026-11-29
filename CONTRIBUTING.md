# Contributing to OpenZen

OpenZen is a coding agent CLI, forked from [Pi](https://github.com/earendil-works/pi) under the MIT
license. See [UPSTREAM.md](UPSTREAM.md) for how changes from upstream are taken.

## The one rule

**You must understand your code.** If you cannot explain what your change does and how it interacts
with the rest of the system, it will not be merged.

Using an agent to write code is fine. Submitting code you do not understand is not. Run the agent
from the repository root so it picks up [AGENTS.md](AGENTS.md).

## Before you open a pull request

```bash
npm install --ignore-scripts
npm run build:offline   # the model data is committed, so no network is needed
npm run check           # lint, dependencies, entry graphs, type check
```

`npm run check` does not run tests. Run the tests of the packages you touched, or `./test.sh` for
all of them on a POSIX shell.

Keep the change focused. `AGENTS.md` lists the code, dependency, and commit rules; the important
ones are:

- direct dependencies are pinned to exact versions;
- do not modify `packages/ai/src/models.generated.ts` or the committed model data by hand;
- no `any` unless there is no alternative.

## Issues and pull requests

There is no contributor gate: issues and pull requests are open to everyone and are reviewed by
maintainers. An issue that is out of scope or lacks the information to reproduce it may be closed
without an answer.

## Reporting a security problem

Do not open a public issue. Follow [SECURITY.md](SECURITY.md).
