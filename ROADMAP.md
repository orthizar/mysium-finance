# Roadmap

Mysium Finance is self-hosted personal finance for people in Switzerland. The goal is for
other people to run it: any Swiss bank, insurer and canton, several users per instance with
OpenID Connect sign-in. Support for a new institution comes from synthetic documents or
anonymised examples that users submit, never from real data.

This file holds themes, non-goals and the milestone list. It changes by pull request only.
The individual items live as issues, on the
[public project board](https://github.com/users/orthizar/projects/10) (Board by status, Roadmap by milestone).

## Principles

- Most of the value works without a model. Inference is optional, off by default and not tied to one provider.
- Every imported number reconciles with the document's own totals, or it goes to review.
- Several users per instance, designed so a hosted service stays possible later without a data-model rewrite.

## Milestones

Milestone numbers are themes, not release versions. "Done" means built and tested on synthetic
data; [what is proven on real documents](#tested-on-real-documents) is listed separately.

| Milestone | Done | Open | Uses a model |
|---|---|---|---|
| [0.3 Foundations](https://github.com/orthizar/mysium-finance/milestone/1) | Households, stable OIDC user id, row-level security, Drizzle, local or S3 storage, one document ingest, parser plug-in contract, anonymiser and synthetic documents, file deletion, automated releases tested before publishing | A release upgrade test with realistic data ([#168](https://github.com/orthizar/mysium-finance/issues/168)) | no |
| [0.4 Any bank](https://github.com/orthizar/mysium-finance/milestone/2) | ISO 20022 camt.053, CSV mappings with web screens | More PDF parsers from contributions ([#14](https://github.com/orthizar/mysium-finance/issues/14)), real samples ([#59](https://github.com/orthizar/mysium-finance/issues/59)), pending payments from phone notifications ([#148](https://github.com/orthizar/mysium-finance/issues/148)) | no |
| [0.5 Investments](https://github.com/orthizar/mysium-finance/milestone/3) | Fee ledger; prices from statements, manual entry and CSV; optional crypto prices from Kraken. No automatic fund prices | Revolut crypto ([#17](https://github.com/orthizar/mysium-finance/issues/17)), depot numbers from real layouts and crypto fees ([#116](https://github.com/orthizar/mysium-finance/issues/116)) | no |
| [0.6 Swiss documents](https://github.com/orthizar/mysium-finance/milestone/4) | eCH-0196 e-tax statement, salary certificate, Pillar 3a certificate (form 21 EDP), benefit statements of Visana and SWICA | More insurers and a franchise overview across statements ([#21](https://github.com/orthizar/mysium-finance/issues/21)) | no |
| [0.7 Inference, any provider](https://github.com/orthizar/mysium-finance/milestone/5) | OCR with confirmed booking of scanned account statements, provider adapters (OpenAI-compatible, Anthropic, Ollama), receipts, suggestions for categories and unknown layouts | OCR on shaded official forms ([#68](https://github.com/orthizar/mysium-finance/issues/68)) | optional |
| [0.8 Insights](https://github.com/orthizar/mysium-finance/milestone/6) | Computed facts per month, the new web design, and a check that rejects text citing numbers outside the evidence | Model-written insights are not built: design note first ([#170](https://github.com/orthizar/mysium-finance/issues/170)). The classifier can file money out as income ([#162](https://github.com/orthizar/mysium-finance/issues/162)) | optional |

## Tested on real documents

The fixtures and tests are synthetic. What still needs real (anonymised) samples or a real run:

| Area | State |
|---|---|
| camt.053, CSV exports | Synthetic only ([#59](https://github.com/orthizar/mysium-finance/issues/59)) |
| Salary certificate | One real text-layer PDF reconciled; one real scan was rejected by its own checks ([#68](https://github.com/orthizar/mysium-finance/issues/68)) |
| Health benefit statements | One real PDF per insurer reconciled, both tiers garant; tiers payant and a layout with several insured persons are untested ([#21](https://github.com/orthizar/mysium-finance/issues/21)) |
| Pillar 3a certificate | Two real certificates of one insurer reconciled; no bank foundation's seen |
| Fund depot numbers | Synthetic only ([#116](https://github.com/orthizar/mysium-finance/issues/116)) |
| eCH-0196 e-tax statement | Never run on a real statement |
| Booking a scanned account statement; HEIC and WebP photos | Not tried on real scans or photos |
| Receipts and model suggestions | Fake providers only, never a real model |
| Kraken prices | Never run against real Kraken responses |

A sample made with the [anonymiser](CONTRIBUTING.md#the-anonymiser), or a report of how many of your
files reconcile, closes a row.

## Non-goals

- **A hosted service.** Not on the roadmap. Households, row-level security and pluggable
  storage keep the door open without committing to it.
- **Moving money.** No payments, trading or anything that initiates a transfer.
- **Bank scraping or stored bank credentials.** Data comes from documents and exports you provide.

## How to propose something

1. Start in [Discussions](https://github.com/orthizar/mysium-finance/discussions) with the idea or question.
2. If it fits, a maintainer turns it into an issue with a milestone and labels.
3. Changes to the **data model, security, the public API or a new dependency** need a short
   design note first: see [docs/rfcs/README.md](docs/rfcs/README.md).
4. Parsers for a new bank, insurer or canton are the easiest way in; see
   [CONTRIBUTING.md](CONTRIBUTING.md) and issues labelled
   [good first issue](https://github.com/orthizar/mysium-finance/labels/good%20first%20issue).
