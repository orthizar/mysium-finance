# Contributing

Thanks for helping. The most valuable contribution is **a parser for another bank**, and
it is also the one that needs the most care.

## Adding a parser

A parser is a directory `packages/core/src/parsers/<institution>/<doc>/`
([RFC 0005](docs/rfcs/0005-parser-contract-and-synthetic-documents.md)):

| File | Content |
|---|---|
| `index.ts` | exports `parser: Parser` (`contract.ts`): `id` = `<institution>.<doc>`, `kind`, `detect`, `parse` |
| `README.md` | what the document is, which printed totals are checked, every tolerance, and (PDF parsers) the `boilerplate` list for the anonymiser |
| `fixtures/<case>.words.json` | `{ "synthetic": true, "generator": "hand", "parser": "<id>", "name": "<file name>", "pages", "words" }` |
| `fixtures/<case>.expected.json` | the result, amounts in Rappen |

**Your statements never leave your machine.** Never attach a real document to an issue or a pull
request, not even a redacted one, and never commit one.

### Checklist

Run the commands in `packages/core`.

- [ ] The document prints a total the parsed items can be checked against. Without one the parser
      cannot book anything.
- [ ] `bun scripts/dump.ts statement.pdf` shows the layout as positioned words.
- [ ] `index.ts`: checks come from the document's own totals (opening + bookings = closing, section
      totals) and use `total()`; other checks use `check()`. Both take the unit of the two figures,
      `"money"` (Rappen) or `"count"` (counts and 0/1 flags). The host (`host.ts`), not your parser,
      decides whether it reconciles. A tolerance is only the issuer's documented rounding: set
      `tolerance: { rappen, reason }` and repeat the reason in the README.
- [ ] The parser is imported in `parsers/registry.ts`, with a unique `kind`. `detect` claims files
      named `<kind>…`. Do not edit any version: it is derived from your sources.
- [ ] PDF parsers: `README.md` starts with the `boilerplate` list: headings and labels printed on every such
      document. Never a name, place or number of a person. A phrase of two or more words counts
      anywhere. A single word may also be a surname, so list it only as a whole line, `^ … $`, with
      `{d}` for a date, `{n}` a figure, `{i}` a token with a digit, `{b}` an IBAN, `{y}` a year and
      `{*}` anything.
- [ ] PDF parsers: `src/anonymise/amounts.ts` has a rule for your `id` that recomputes the figures your checks
      derive (an empty rule if none are).
- [ ] At least one reconciling fixture and one that must not reconcile (`<case>.broken`), made with
      the anonymiser or by hand with invented values (`MUSTER ANNA`, `Pizzeria Roma`, IBAN
      `CH93 0076 2011 6238 5295 7`). You read every line of them.
- [ ] `bun run test` and `bun run typecheck` pass (from the repository root).
- [ ] `bun scripts/check.ts <dir>` over as many of your statements as you have: all reconcile. It
      only reads files whose names `detect` claims. Report the counts in the PR ("47/47").

camt.053 and CSV are plug-ins too, for text documents (`input: "text"`): the modules are
`parsers/camt053.ts` and `parsers/csv.ts`, and their fixtures are `<case>.input.json` with the
content as `data` (CSV: also `mapping`), expecting a list of statements. The anonymiser does not
cover them: write their fixtures by hand with invented values.

### Worked example: Musterbank

A made-up bank whose statement prints:

```text
Musterbank account statement
IBAN CH93 0076 2011 6238 5295 7
MUSTER ANNA
              Old balance                   1'000.00
05.01.2026    Pizzeria Roma                   -45.50
25.01.2026    Muster AG                     5'200.00
              New balance                   6'154.50
```

**1. The parser**, `parsers/musterbank/statement/index.ts`:

```ts
import { wordLines, type PdfText } from "../../../pdf";
import { amounts, box, check, isoDate, sum, text, total, type ParsedStatement, type ParsedTxn } from "../../common";
import { detector, type Parser } from "../../contract";

export function parseStatement(pdf: PdfText): ParsedStatement {
  let account = "";
  let opening: number | undefined;
  let closing: number | undefined;
  const txns: ParsedTxn[] = [];
  for (const line of wordLines(pdf.words)) {
    const t = text(line);
    const iban = /^IBAN (CH[\d ]+)$/.exec(t);
    if (iban) account = iban[1]!.replace(/\s/g, "");
    const amount = amounts(line).at(-1);
    if (!amount) continue;
    const date = isoDate(line[0]!.text);
    if (t.startsWith("Old balance")) opening = amount.r;
    else if (t.startsWith("New balance")) closing = amount.r;
    else if (date) {
      const label = text(line.slice(1).filter((w) => w.x1 < amount.w.x0));
      txns.push({ date, amount: amount.r, currency: "CHF", text: label, details: [], boxes: [box(line)] });
    }
  }
  const checks = [
    check("both balances found", 1, opening !== undefined && closing !== undefined ? 1 : 0, "count"),
    total("old balance + bookings = new balance", closing ?? 0, (opening ?? 0) + sum(txns.map((t) => t.amount)), "money"),
  ];
  return { kind: "account", account, opening: opening ?? 0, closing: closing ?? 0, txns, checks, reconciled: checks.every((c) => c.ok) };
}

export const parser: Parser = {
  id: "musterbank.statement",
  kind: "musterbank_statement",
  institution: "Musterbank",
  country: "CH",
  docType: "statement",
  detect: detector(
    (name) => name.startsWith("musterbank_statement"),
    (page1) => page1.some((l) => /^Musterbank account statement/.test(l)),
  ),
  parse: (doc) => parseStatement(doc.pdf!),
};
```

**2. Register it** in `parsers/registry.ts`:

```ts
import { parser as musterbank } from "./musterbank/statement";
// ... and add `musterbank` to the list that is registered.
```

**3. The README**, `parsers/musterbank/statement/README.md`:

```markdown
---
boilerplate:
  - "Musterbank account statement"
  - "^ IBAN {b} $"
  - "^ Old balance {n} $"
  - "^ New balance {n} $"
---
# musterbank.statement

Musterbank account statement.

Printed total checked: old balance + bookings = new balance.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
```

**4. The anonymiser rule**, in `RULES` in `src/anonymise/amounts.ts`. Every figure gets a new random
value; the rule derives the ones the document computes:

```ts
"musterbank.statement": (lines) => {
  const figure = (re: RegExp) => lines.find((l) => re.test(l.text))?.cells.at(-1);
  const booked = lines.filter((l) => /^\d{2}\.\d{2}\.\d{4}/.test(l.text)).map((l) => l.cells.at(-1)?.value ?? 0);
  const closing = figure(/^New balance/);
  if (closing) closing.value = (figure(/^Old balance/)?.value ?? 0) + sum(booked);
},
```

**5. The fixtures**, from a statement of yours:

```bash
bun scripts/anonymise.ts ~/statements/january.pdf --parser musterbank.statement
```

It writes `musterbank.statement.anonymised.words.json` and `.expected.json` next to the PDF, or
nothing at all. Read the printed lines, then move both into `fixtures/` as `statement.words.json`
and `statement.expected.json`. For the broken case, copy the words file to
`wrong-balance.broken.words.json`, change the digits of the new balance, and write what the parser
makes of it:

```bash
F=src/parsers/musterbank/statement/fixtures/wrong-balance.broken bun -e '
const { parse } = await import("./src/parsers");
const f = process.env.F;
const words = await Bun.file(f + ".words.json").json();
await Bun.write(f + ".expected.json", JSON.stringify(parse("musterbank_statement", words), null, 2) + "\n");'
```

**6. Test**: `bun run test`, `bun run typecheck`, then `bun scripts/check.ts <dir>`.

### The anonymiser

`bun scripts/anonymise.ts <file.pdf> --parser <id> [--pdf]` runs offline on your machine.

**PDFs only.** It cannot anonymise camt.053 XML or CSV exports and refuses `--parser camt053` and
`--parser csv`. Never share such an export; make a sample by hand with invented values.

- Every word is replaced unless it is plain punctuation, a currency code or matches the parser's
  `boilerplate` list. Placeholders have their own shape, not the original's. Amounts and other
  figures are random, totals are recomputed, and dates move by weeks (older dates, such as birth
  dates, become 01.01.1970). IBANs come from the synthetic allow-list. Documents with private-use
  characters are refused.
- It writes only if the original reconciles, the result reconciles, and no replaced value or
  original amount is found in the result.
- It keeps the **layout**: page sizes, word positions, the number of bookings, the number of digits
  of each figure and the order of everything. Neighbouring replaced words become one, but where a
  figure or label follows a name in the same column, or words stand far apart, their positions can
  still hint at how long it was. `--pdf` also draws the result, for you to look at.
- A phrase on the boilerplate list is kept wherever it appears, including inside a booking text.
  The check is not proof: **read every line before committing**, and report anything personal that
  survived.

A salary certificate is moved by whole years, and every date on it gets a random day. Scans without a text layer are not
supported.

### Without a real document

`bun scripts/synth.ts <parser> --months 12 --seed 7 --out synth-out` makes invented PostFinance
documents with known totals, as words JSON, expected JSON and PDF. The same seed gives the same
files. For a new layout, add a generator to `src/synth/index.ts`.

**Submitting a fixture dedicates it to the public domain under
[CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/)**; the code stays AGPL-3.0-only.

## Everything else

- `bun run test`, `bun run typecheck` and the web build must pass. Changes to server SQL or migrations
  should also run the Postgres integration tests (see [docs/architecture.md](docs/architecture.md#integration-tests-real-postgres)).
- `e2e/run.sh` runs the browser smoke test (Playwright) against the whole app in throwaway containers;
  it needs only Docker. Playwright is a dependency of `e2e/` alone: bump it in `e2e/package.json` and
  `e2e/Dockerfile` together.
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
Conventional Commits on `main` and opens a release PR, which merges by itself once its checks
pass: every merge that changes something releases. A change that needs an upgrade step must be
marked with `!` in the title, which keeps the release PR for a maintainer to merge. Do not tag or
bump versions by hand. Details in [docs/releasing.md](docs/releasing.md).

## AI-assisted contributions

Welcome, with the same bar as any other. You are responsible for what you submit: read it,
run it, understand it. Disclose the agent in the PR template. Agents follow
[AGENTS.md](AGENTS.md).

See [AGENTS.md](AGENTS.md) for the full rule set (it applies to humans too).
