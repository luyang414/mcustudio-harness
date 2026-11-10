# Contributing

Thank you for contributing to Agent Desktop.

## Before you start

- Use Node.js >= 22.19 and pnpm 11.
- For substantial changes, open an Issue first. Small fixes and docs can go straight to a PR.
- Read `AGENTS.md` and `docs/AGENTS.md`.

## Development

```sh
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Run the smallest checks that cover your change; CI owns the exhaustive matrix.

## Pull requests

- Reference a same-repository Issue (`Fixes #N` or `Refs #N`).
- Fill the PR template, including Testing and AI Usage.
- Include docs, skills, and Agent Notes updates in the same PR.
- Add negative evidence for any changed acceptance rule.
- Do not commit secrets, private archives, build artifacts, or `node_modules`.

## DCO

All commits must be signed off:

```sh
git commit -s -m "feat: ..."
```

The sign-off certifies that you have the right to submit the change under the project's MIT license.

## Review

- At least one human approval is required; agents may not approve their own work.
- Review focuses on correctness, lifecycle, security, contract compatibility, and test strength.
- Be respectful; see `CODE_OF_CONDUCT.md`.
