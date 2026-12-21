# Agent development workflow

How agent-written changes get from an issue to `main` with independent review, spending as few
tokens as possible. It adds to [AGENTS.md](../AGENTS.md); where they differ, AGENTS.md wins.

## Principles

1. **The author never reviews its own work.** A review is a fresh agent that gets the diff and
   the issue, not the author's reasoning or its summary. A reviewer that is handed a conclusion
   tends to confirm it.
2. **Deterministic checks first.** Tests, typecheck, build and the reconciliation gate cost no
   model tokens. Model review only sees a diff that is already green.
3. **A human merges.** Agent review reduces the human's load; it does not replace it.
4. **Small diffs.** One concern per PR. Review cost grows faster than diff size.

## Pipeline

| Stage | Who | Cost control |
|---|---|---|
| 1. Scope | Orchestrator picks an issue, names files and the AGENTS.md rules that apply | One short brief per task; no repo-wide exploration |
| 2. Implement | Author agent, own worktree and branch | Reads only the issue, `architecture.md` and files it touches |
| 3. Gate | Author runs `bun run test`, `bun run typecheck`, web build if web changed | No model tokens |
| 4. Push | Branch pushed, never `main` | |
| 5. Review | Independent reviewer agent via `/code-review` at `medium` | Input is `git diff main...branch` plus the issue; output is findings only |
| 6. Fix | Author (or a fresh agent) fixes confirmed findings | Only findings marked CONFIRMED |
| 7. PR | Opened with the "AI assistance" section filled in | |
| 8. Human review | Code owner reviews and squash-merges after CI | Reads the PR body and the reviewer's findings, not the transcript |

Use `high` review only for parsers, migrations and auth. Never use `max` or `ultra` unless a
human asks.

## Review checklist (reviewer agent)

Report only defects, each with a failing input. Skip style.

- Money: any float, any rounding other than the bank's documented one.
- Reconciliation: can a document that does not reconcile still create bookings?
- Double counting: does a confirming document add a booking instead of evidence?
- Parser versions are derived (`parsers/version.ts`), never hand-edited; migration numbered correctly and append-only.
- Fixtures contain no real names, IBANs or amounts.
- The linked issue, its milestone and ROADMAP.md match what the PR does; every open gap has an issue.
- Browser code never sees the backend token.
- Tests exercise the failure path (non-reconciling input), not only the happy path.

## Issues and the roadmap stay current

The issues and [ROADMAP.md](../ROADMAP.md) are the shared memory of the project. Agents and
humans keep them true as part of the work, not afterwards.

- **Before work:** the change has an issue with a milestone and area label. Open one if it is
  missing (a `trivial` PR is the only exception). Say in the issue which PR will close it.
- **During work:** if the scope changes or a decision is made, comment on the issue. When a PR
  covers only part of an issue, move the remainder into a new issue first, then use `Fixes #N` on the
  original: `pr-checks` accepts only `Closes`, `Fixes` or `Resolves` (or the `trivial` label).
- **Every gap is an issue.** A "Known gaps" item in a PR body that will not be fixed in that PR
  gets its own issue, linked from the PR. Gaps that need a real document, database or service
  say so in the issue.
- **After merge:** `Fixes #N` closes the issue and the project board follows. Check that nothing
  merged left a stale issue, label or milestone behind.
- **Roadmap:** edit ROADMAP.md in the same PR when a milestone's theme, a non-goal or the order
  changes. Milestones are the schedule; do not duplicate item lists in the file.
- **Reviewers** flag a PR whose issue or roadmap is out of date as a finding.

Never put real data, names or credentials in an issue. They are public.

## Running agents in parallel

- One worktree and one branch per agent. Agents never share a working tree.
- Hand out disjoint files. Anything shared is touched by one agent only: the
  migration number sequence, `bun.lock`, `parsers/index.ts`.
- The orchestrator reserves migration numbers and per branch up front,
  or merges branches one at a time and rebases the rest.
- Do not run `bun install` in a worktree unless dependencies changed, since it rewrites `bun.lock`.

## Token budget rules

- Brief agents with a path, an issue number and the rules, not pasted file contents.
- Ask for reports of five lines or fewer: branch, what changed, test status, open questions.
- Never read an agent's transcript; read its report and the diff.
- Review the diff, not the repository. Pass `--max-findings` to cap output.
- Prefer one reviewer per PR over one per dimension, until a defect class slips through.
- Stop after two review rounds. If a third is needed, the change is too big; split it.

## What this does not give you

Agent review catches defects a second reader would catch. It does not check a parser against a
real bank document. Layout assumptions need one anonymised real sample before merge, and the PR
says so when that has not happened.
