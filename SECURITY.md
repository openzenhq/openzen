# Security Policy

## How OpenZen runs

OpenZen is a coding agent that runs locally, in your user account, with that account's permissions.

It has **no built-in permission system**: it can read, write, and execute anything the user running
it can, including your credentials, your SSH keys, and any file you can write. It is not a sandbox.

The local user account and the files that account can write are inside the same trust boundary as
the OpenZen process. If an attacker can modify files in that boundary, they can influence what the
agent does.

## Containing it

If you need a boundary stronger than "the user's permissions", run OpenZen inside one:

- **Plain Docker**: run the whole `openzen` process in a container. See
  [packages/coding-agent/docs/containerization.md](packages/coding-agent/docs/containerization.md).
- **Gondolin extension**: keep `openzen` and provider credentials on the host and route the built-in
  tools into a local Linux micro-VM.
- **OpenShell**: run the whole process in a policy-controlled sandbox.

## What OpenZen sends where

- **Model providers**: prompts, tool output, and files you attach, plus a `User-Agent` and attribution
  headers identifying the client. The provider you configure receives this.
- **`openzen.dev`**: version checks, the model catalog refresh, and shared-session links. All of them
  degrade gracefully when the host is unreachable.
- **Nowhere else.** There is no telemetry endpoint and no install ping. A bug report is written to a
  zip file on your machine and is only shared if you send it yourself.

## Reporting a vulnerability

Report it privately through GitHub's [security
advisories](https://github.com/openzenhq/openzen/security/advisories/new). Do not open a public
issue.

Include the version (`openzen --version`), your platform, what you did, and what happened. If the
problem involves a provider request, the request shape matters; the credentials do not, so redact
them.

## Upstream

OpenZen is derived from Pi, Copyright Earendil Inc., under the MIT license. See
[THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt). Security problems in code inherited from
upstream are handled here, and the report is passed upstream where that is useful.
