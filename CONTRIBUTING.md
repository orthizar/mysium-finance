# Contributing

Thanks for helping. The most valuable contribution is **a parser for another bank**, and
it is also the one that needs the most care.

## Adding a parser

A parser is a directory `packages/core/src/parsers/<institution>/<doc>/`
([RFC 0005](docs/rfcs/0005-parser-contract-and-synthetic-documents.md)):

| File | Content |
|---|---|
| `index.ts` | exports `parser: Parser` (`contract.ts`): `id` = `<institution>.<doc>`, `kind`, `detect`, `parse` |
| `README.md` | what the document is, which printed totals are checked, every tolerance |
| `fixtures/<case>.words.json` | `{ "synthetic": true, "generator": "hand", "parser": "<id>", "name": "<file name>", "pages", "words" }` |
| `fixtures/<case>.expected.json` | the result, amounts in Rappen |

1. Run `bun scripts/dump.ts statement.pdf` in `packages/core` to see the layout as positioned
   words.
2. Write `index.ts`. Checks come from the document's own totals (opening + bookings = closing,
   section totals) and use `total()`; other checks use `check()`. The host (`host.ts`), not your
   parser, decides whether it reconciles: all checks pass, and anything that carries bookings,
   trades or holdings has at least one `total`. A tolerance is only the issuer's documented
   rounding: set `tolerance: { rappen, reason }` and repeat the reason in the README.
3. Import it in `parsers/registry.ts`. The parser version is derived from your module, what it
   imports and the host rules; do not edit it.
4. Add at least one reconciling fixture and one that must not reconcile (`<case>.broken`).
   `parsers/fixtures.test.ts` picks them up. Write them by hand with invented values
   (`MUSTER ANNA`, `Pizzeria Roma`, IBAN `CH93 0076 2011 6238 5295 7`); never copy from a real
   document. **Submitting a fixture dedicates it to the public domain under
   [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/)**; the code stays AGPL-3.0-only.
5. Run `bun scripts/check.ts <dir>` over as many real statements as you have, locally. All must
   reconcile. Report the counts in your PR (for example, "47/47 statements reconcile").

camt.053 and CSV are plug-ins too, for text documents (`input: "text"`): the modules are
`parsers/camt053.ts` and `parsers/csv.ts`, and their fixtures are `<case>.input.json` with the
content as `data` (CSV: also `mapping`), expecting a list of statements.

**Never attach real statements** to issues or PRs, and never commit them. If a layout needs
discussing, share a `dump.ts` excerpt with every name, number and amount replaced by hand.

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
