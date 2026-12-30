# RFCs

A short design note, written before the code, for changes that are hard to undo or that other
people build on. It lets contributors and maintainers agree on the approach while it is still cheap to change.

## When an RFC is required

Open one before changes to:

- the data model (tables, ownership, migrations strategy),
- security (authentication, authorisation, row-level security, storage of originals),
- a public API (HTTP endpoints, parser contract, inference adapter interface),
- a new runtime dependency.

Everything else needs only an issue. Label the issue or PR `needs-rfc`; the `pr-checks` workflow
then requires a changed or linked file in this directory.

## Process

1. Open an issue with the **RFC** form, or find the existing roadmap issue.
2. Copy [0000-template.md](0000-template.md) to `NNNN-short-title.md`. `NNNN` is the next free
   number, zero-padded. Open a PR with the label `rfc`, status **Draft**.
3. Discussion happens on the PR. Keep it to the point; record rejected options in the RFC.
4. A maintainer merges it with status **Accepted** or **Rejected**. Merging records the decision,
   it does not mean the code exists.
5. Implementation PRs link the RFC. If the design changes, edit the RFC in the same PR.

## Statuses

| Status | Meaning |
|---|---|
| Draft | Under discussion |
| Accepted | Decided; implement as written |
| Rejected | Decided against; kept so the reasoning is not lost |
| Superseded | Replaced by a later RFC, named in the header |

## Index

Files in this directory, in numeric order. Numbers are never reused.

| Number | Title | Status | Milestone |
|---|---|---|---|
| 0001 | [Households, stable OIDC subject and row-level security](0001-households-oidc-subject-rls.md) | Accepted (2026-12-17) | 0.3 Foundations |
| 0002 | [Drizzle for schema and queries](0002-drizzle.md) | Accepted (2026-12-17) | 0.3 Foundations |
| 0003 | [Storage interface for original documents](0003-storage-interface.md) | Accepted (2026-12-17) | 0.3 Foundations |
| 0004 | [One ingest path for every document](0004-generic-document-ingest.md) | Accepted (2026-12-17) | 0.3 Foundations |
| 0005 | [Parser plug-in contract and synthetic documents](0005-parser-contract-and-synthetic-documents.md) | Accepted (2026-12-17) | 0.3 Foundations |
| 0006 | [Inference provider adapters](0006-inference-provider-adapters.md) | Accepted | 0.7 Inference, any provider |
| 0007 | [Price source for funds and crypto](0007-price-source-funds-crypto.md) | Accepted (2026-12-22) | 0.5 Investments |
| 0008 | [eCH-0196 e-tax statement](0008-ech-0196-tax-statement.md) | Accepted | 0.6 Swiss documents |
| 0009 | [Safe de-duplication so OCR-read documents can book](0009-ocr-safe-deduplication.md) | Accepted | 0.7 Inference, any provider |
| 0010 | [Phone notification payments and booking sources](0010-payment-events.md) | Accepted (2026-12-24) | 0.4 Any bank |
| 0011 | [Model-written insights from computed aggregates](0011-model-written-insights.md) | Rejected (2026-12-25) | 0.8 Insights |
| 0012 | [Foreign-currency accounts](0012-foreign-currency-accounts.md) | Accepted | 0.4 Any bank |
| 0013 | [Overlapping documents](0013-overlapping-documents.md) | Draft | 0.4 Any bank |
