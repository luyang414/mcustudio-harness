# AGENTS.md — GitHub automation

CI owns the exhaustive matrix; local hooks stay fast.

- `ci.yml` is the single P0 workflow. Its jobs are `static`, `test`, `build`; job names are required-check names.
- Keep `pnpm install --frozen-lockfile`; do not add `--no-frozen-lockfile`.
- `static` runs lint, typecheck, boundaries, agent-notes, vendor, docs, secrets.
- `test` and `build` run on Ubuntu and Windows.
- `permissions: contents: read` is the default; do not add write permissions without a dedicated workflow.
- When a job name changes, update `docs/development.md` and the branch-protection required checks together.
