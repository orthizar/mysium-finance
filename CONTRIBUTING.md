# Contributing

Thanks for helping. The most valuable contribution is **a parser for another bank**, and
it is also the one that needs the most care.

## Adding a bank

1. Run `bun scripts/dump.ts statement.pdf` in `packages/core` to see the layout as positioned
   words.
2. Write `packages/core/src/parsers/<bank>.ts` returning a `ParsedStatement`, with checks
   derived from the document's own totals (opening + bookings = closing, section totals).
3. Register it in `parsers/index.ts`. `PARSER_VERSION` is derived from the sources; do not edit it.
4. Run `bun scripts/check.ts <dir>` over as many real statements as you have. All must
   reconcile. Report the counts in your PR (for example, "47/47 statements reconcile").
5. Add unit tests with **synthetic** data only.

**Never attach real statements** to issues or PRs, and never commit them. If a layout needs
discussing, share an anonymised `dump.ts` excerpt.

## Everything else

- `bun run test`, `bun run typecheck` and the web build must pass. Changes to server SQL or migrations
  should also run the Postgres integration tests (see [docs/architecture.md](docs/architecture.md#integration-tests-real-postgres)).
- Conventional Commits; the body explains why.
- Amounts are integer Rappen. Migrations are append-only.

## Fuzzing

Code that reads untrusted input (XML, CSV, amounts, the insights number gate) has property-based
tests with [fast-check](https://fast-check.dev) in `packages/core/src/**/*.fuzz.test.ts`. They run
with `bun run test` and use a fixed `seed`, so CI is deterministic. When a property fails, the
output prints the `seed` and `path` of the failing run and a shrunk counterexample. To replay it,
add them to the `cfg` at the top of that file (`{ seed, path, numRuns }`), fix the bug, and keep
the counterexample as a plain example test. To explore beyond the fixed seed, temporarily raise
`numRuns` or change `seed`. A new parser that takes untrusted input should come with a fuzz test.

## Changing the database schema

The schema is declared in `packages/core/src/db/schema.ts` (Drizzle,
[RFC 0002](docs/rfcs/0002-drizzle.md)). Migrations stay hand-reviewable `NNN_name.sql` files.

1. Edit `schema.ts`.
2. `bun run db:generate <name>` writes the next `migrations/NNN_<name>.sql` and refreshes
   `db/schema.snapshot.json`. Commit both.
3. Read the SQL. Backfills, functions, roles and grants that Drizzle does not model go into the
   same file by hand.

Never edit an applied migration. CI's "schema drift" job applies all migrations to a fresh
Postgres and fails if they disagree with `schema.ts` or the snapshot. Locally,
`DATABASE_URL=postgres://… bun test packages/core/src/db` runs the same check (the database
test skips without it; the role needs `CREATE DATABASE`).

## Flow

1. For anything larger than a small fix, open an issue or discussion first, and keep the issue
   current as the work changes (maintainers and agents update it, and ROADMAP.md, with the PR). Changes to the data
   model, security, a public API or a new dependency need an [RFC](docs/rfcs/README.md). See
   the [ROADMAP](ROADMAP.md) for where the project is going.
2. Fork or branch, keep the PR to one concern, and fill in the PR template.
3. The PR title is a Conventional Commit (`feat(core): ...`). PRs are **squash merged**, so
   the title becomes the changelog entry.
4. Rulesets require CI to pass; no approval is required, and the code owner reviews
   outside PRs. Signed commits are encouraged.
5. Be kind: see the [Code of Conduct](CODE_OF_CONDUCT.md). Questions go to
   [Discussions](https://github.com/orthizar/mysium-finance/discussions), see
   [SUPPORT.md](SUPPORT.md).

Vulnerabilities go through a private advisory, never a public issue: [SECURITY.md](SECURITY.md).

## Licence and sign-off

Contributions are licensed under [AGPL-3.0-only](LICENSE), the project's licence. There is no
CLA and no DCO sign-off requirement.

## Releases

Releases are automated. [release-please](https://github.com/googleapis/release-please) reads
Conventional Commits on `main`, opens a release PR, and merging it tags and publishes
immutable images. Do not tag or bump versions by hand. Details in
[docs/releasing.md](docs/releasing.md).

## AI-assisted contributions

Welcome, with the same bar as any other. You are responsible for what you submit: read it,
run it, understand it. Disclose the agent in the PR template. Agents follow
[AGENTS.md](AGENTS.md).

See [AGENTS.md](AGENTS.md) for the full rule set (it applies to humans too).
