# RFC 0005: Parser plug-in contract and synthetic documents

- Status: Accepted (2026-12-17)
- Milestone: 0.3 Foundations
- Depends on: 0004 (routing by `detect`).

## Summary

Every parser becomes a self-contained module with one contract: `detect` (does this document
belong to me?), `parse` (positioned words → bookings or evidence) and `checks` (the document's
own printed totals). The host, not the parser, decides whether a result reconciles. Each parser
ships synthetic fixtures with expected output. A local anonymiser turns a contributor's real
document into a shareable fixture: names, IBANs, addresses and amounts are replaced, layout
kept, and the totals still reconcile. Real documents never leave the contributor's machine.

## Motivation

- Support for other banks, insurers and cantons has to come from contributors, who cannot
  share their statements. Today the only path is "describe the layout" in the parser-request
  form.
- The registry in `packages/core/src/parsers/index.ts` is a hand-written map keyed by
  PostFinance filename prefixes; adding a bank means editing `DocKind`, `kindFromName` and the
  map.
- `reconciled` is computed inside each parser (`evidence()` sets `checks.every(ok)`); a parser
  that returns no checks reconciles trivially.
- One global `PARSER_VERSION` marks every parse outdated when any parser changes.

## Design

### Contract

```ts
// packages/core/src/parsers/contract.ts
export interface DocInput {
  name: string; mime: string; hint?: DocTypeHint;
  pdf?: PdfText;            // PDFs: positioned words from extractWords()
  text?: string;            // XML/CSV (0.4)
}
export interface Detection { confidence: number; reason: string }   // 0..1
export type ParseResult = ParsedStatement | ParsedEvidence;          // today's types, unchanged
export interface Parser {
  id: string;               // "<institution>.<doc>", e.g. "postfinance.rep"
  version: number;          // bump on any change; replaces the global PARSER_VERSION
  institution: string;      // "PostFinance"
  country: "CH";
  docType: "statement" | "card" | "evidence" | "tax" | "insurance" | "salary";
  detect(doc: DocInput): Detection | null;     // pure, fast, no I/O
  parse(doc: DocInput): ParseResult;           // pure; throws only on malformed input
}
export function register(p: Parser): void;
```

Host rules, enforced in `parse-job.ts`, not trusted to parsers:

- `reconciled = checks.length > 0 && checks.every(c => c.ok)`. A result with no checks is
  `review`. At least one check must tie the items to a printed total (`opening + Σ = closing`,
  a section total, a card bill total); `Check` gains `kind: "total" | "field"` and the host
  requires one `total`.
- Tolerances exist only as `Check.tolerance` with a `reason` naming the issuer's documented
  rounding (card bills rounded to 5 Rappen). A test fails on any tolerance in a parser without
  a matching entry in that parser's `README.md`.
- Evidence results never create bookings (unchanged rule).
- `parses.parser` stores `id`, `parses.parser_version` the parser's own `version`; a parse is
  outdated when its parser's version moved. `pr-checks.yml` changes from "bump
  `PARSER_VERSION`" to "bump `version` in every parser directory the PR touches" (see Decisions:
  that change happens with the implementation, not now).

### Layout

```
packages/core/src/parsers/
  contract.ts  registry.ts  common.ts
  postfinance/rep/        index.ts  parse.test.ts  README.md  fixtures/*.words.json  fixtures/*.expected.json
  postfinance/kk/  …
```

`registry.ts` imports each `index.ts` explicitly (no filesystem scanning: works in the Bun
bundle and keeps the list reviewable). Today's six parsers move as-is into this layout with ids
`postfinance.rep|kk|kk_interest|dep|tax|cre`; their `detect` wraps today's filename rule and
adds a content signal (the issuer's name and document title on page 1).

### Fixtures

A fixture is the parser's input and output, not a PDF (maintainers also keep one or two generated
synthetic PDFs for end-to-end extraction tests of `pdf.ts`; see Decisions):

- `*.words.json`: `PdfText` (as `scripts/dump.ts` prints) plus a header
  `{ "synthetic": true, "generator": "anonymise@1" | "hand", "parser": "postfinance.rep" }`.
- `*.expected.json`: the `ParseResult`, with amounts in Rappen.

`parse.test.ts` is generic: for each fixture, `detect` must pick this parser, `parse` must equal
the expected output, and the host rules must mark it reconciled (or, for negative fixtures named
`*.broken.*`, not). A parser PR needs at least one reconciling fixture and one broken one.

### Anonymiser (`bun scripts/anonymise.ts <file.pdf> --parser <id>`)

Runs only locally and offline; writes only next to its input.

1. Extract words and run the named parser; the original must reconcile, or the tool stops.
2. **Default deny on text.** Every word is replaced unless it is on the parser's boilerplate
   list (`README.md` front matter: column headings, legal text, the issuer's own name), a date,
   or an amount. Replacements come from placeholder pools (`MUSTER ANNA`, `Pizzeria Roma`,
   `Musterstrasse 1, 8000 Zürich`), mapped consistently within the document so repeated
   merchants stay repeated (the categoriser fixtures rely on this).
3. **IBANs and account numbers**: replaced by valid-checksum synthetic IBANs from a reserved
   list in `packages/core/src/synthetic.ts`; the same list is the allow-list for the
   fixtures guard in `pr-checks.yml`.
4. **Amounts**: each booking gets a new random amount of similar magnitude; the tool then
   recomputes running balances, section totals, opening/closing and card totals in the same
   order the parser's checks read them, and writes each new figure into the original word's box
   (right-aligned to `x1`, same thousands separator). Dates shift by a whole number of weeks.
5. Re-run the parser on the output: it must reconcile, and a leak scan must find none of the
   original's replaced tokens, IBANs or amounts. On any failure the tool writes nothing.
6. Print a summary for the contributor to read before committing.

A second, optional output (`--pdf`) re-draws the anonymised words onto blank pages at the same
coordinates, for people who want to see the result. It is never committed and never needed by
tests.

### Synthetic generator

`bun scripts/synth.ts <parser> --months 12 --seed 7` builds `PdfText` from a parser's
layout description (column x-positions, line height, header words) with random bookings that
reconcile by construction. Used for fuzzing parsers and for issuers where no contributor has a
document yet.

## Alternatives rejected

- **Committing redacted PDFs.** Redaction in PDFs is notoriously leaky (text under boxes,
  metadata, incremental saves).
- **Fixtures as hand-written words only.** Too costly for real layouts; misses quirks the
  anonymiser preserves (word splits, overprinted glyphs as extracted).
- **Plug-ins loaded from npm at runtime.** Supply-chain risk in a finance app; parsers are
  reviewed code in this repo.
- **Parsers deciding `reconciled`.** Lets one bug pass unchecked numbers to the totals.

## Security & privacy

The anonymiser is default-deny, verifies its own output, and never uploads. The fixtures guard
in CI is best effort; human review of every fixture remains. CONTRIBUTING.md and the
parser-request form point to the anonymiser and repeat: never attach a real document.

## Migration/rollout

Move the six parsers (no behaviour change; versions start at today's `PARSER_VERSION` = 2),
add `contract.ts`, `registry.ts`, host rules, then the anonymiser and generator. Existing
parses are migrated by mapping `parses.parser` (`rep` → `postfinance.rep`) in a migration.

## Decisions

Accepted by the maintainer; each is reflected in the Design above.

- **A per-parser `version` replaces the global `PARSER_VERSION`** entirely; there is no registry
  version. When this is implemented, these must change in the same PR, and not before:
  the "Bump `PARSER_VERSION`" rule in `AGENTS.md`, the same rule in `CONTRIBUTING.md`, and the
  parser-version rule in `.github/workflows/pr-checks.yml` (to "bump `version` in every parser
  directory the PR touches"). Until then the global rule stands.
- **Contributed fixtures are licensed CC0-1.0**, as the code stays AGPL. `CONTRIBUTING.md` and
  the PR template state that submitting a fixture dedicates it to the public domain under
  CC0-1.0, and the fixtures directories carry that notice.
- **Fixtures are words JSON**, not PDFs. Additionally maintainers keep one or two generated
  synthetic PDFs for end-to-end extraction tests of `pdf.ts`, so pdf.js changes are still covered.

## Implementation notes (contract, registry, host rules)

Where the code differs from the text above:

- **Versions stay derived, per parser.** `PARSER_VERSION` had become a source hash before
  implementation, so there is no hand-bumped `version` field and no "bump it" rule in CI.
  `versionOf(id)` hashes the parser's module, everything it imports at run time (shared helpers,
  `pdf.ts`) and `host.ts`. A document without a
  parser hashes all sources, so it shows as outdated when a parser appears or changes.
- **Nine parsers**: the six listed, `ch.lohnausweis`, `camt053` and `csv`. The last two read text
  (`input: "text"`, `DocInput.data`, `DocInput.mapping`); `ParseResult` may be a list of
  statements (camt.053), and the host gates each. They keep their ids, so no migration.
- **Host rules** live in `host.ts` and are applied by `parse()`, the only way `parse-job.ts` runs a
  parser. A `total` check is required for statements that may book and for evidence with trades or
  holdings. Single-booking proofs and evidence with fields only (card interest, e-tax statement)
  print no total, never book, and reconcile on their field checks. `Check.kind` is optional and
  absent means `field`; `tolerance` is `{ rappen, reason }`.
- **Routing is unchanged**: by file name (`files.kind`). `detect` adds a title signal for RFC 0004;
  the titles are not yet verified against real documents, and the issuer's name is not used
  because it may be a logo, not text.
- **Migration 011** maps `parses.parser` to the id.

Anonymiser and generator:

- **The anonymiser handles PDFs only.** Text parsers (`input: "text"`) are refused; every other
  registered parser needs a rule, which a test enforces.
- **Words are merged as parsers read them** (`wordLines`); a fixture does not keep the extraction's
  word splits, so that no fragment of a name can slip through.
- **Amounts are re-derived by a rule per parser** (`src/anonymise/amounts.ts`), outside the parser
  directories so that it does not change parser versions.
- **Boilerplate is a list of line templates**, not of words: a single word is kept only in its
  exact line, because headings are surnames too.
- **Salary certificates move by whole years**, not weeks, and each date gets a random day: their
  dates are personal to the day. Dates
  older than the year before the document's own become 01.01.1970.
- **IBANs** are the three on the CI allow-list, so different accounts can share one.
- **The generator** covers the six PostFinance parsers and describes their layouts itself
  (`src/synth/`). `ch.lohnausweis` has none.
