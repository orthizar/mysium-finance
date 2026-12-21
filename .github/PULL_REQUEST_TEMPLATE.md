<!-- Title: Conventional Commit, e.g. `feat(core): parse X statements`. Squash merge uses it. -->

## What

## Why

<!-- What was rejected, and why. Link issues: Fixes #123 -->

## Checklist

- [ ] `bun run test` passes
- [ ] `bun run typecheck` passes
- [ ] Web build passes (`cd packages/web && bun --bun ./node_modules/.bin/next build`)
- [ ] Parser change: every file reconciles (give counts, e.g. 47/47)
- [ ] Schema change: new append-only migration, no applied one edited
- [ ] No real financial documents or personal data, including in fixtures and logs
- [ ] Amounts are integer Rappen, no floats
- [ ] Fixtures I add are synthetic and dedicated under CC0-1.0
- [ ] Touches `.github/`, Dockerfiles, secrets or dependencies: said so here

## AI assistance

<!-- Pick one and complete it. -->
- [ ] None
- [ ] Agent: <!-- name and model --> . A human reviewed every line before opening this PR.
