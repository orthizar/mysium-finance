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
- `PARSER_VERSION` bumped; migration numbered correctly and append-only.
- Fixtures contain no real names, IBANs or amounts.
- Browser code never sees the backend token.
- Tests exercise the failure path (non-reconciling input), not only the happy path.

## Running agents in parallel

- One worktree and one branch per agent. Agents never share a working tree.
- Hand out disjoint files. Anything shared is touched by one agent only: `PARSER_VERSION`, the
  migration number sequence, `bun.lock`, `parsers/index.ts`.
- The orchestrator reserves migration numbers and the `PARSER_VERSION` value per branch up front,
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
