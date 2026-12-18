# Roadmap

Mysium Finance is self-hosted personal finance for people in Switzerland. The goal is for
other people to run it: any Swiss bank, insurer and canton, several users per instance with
OpenID Connect sign-in. Support for a new institution comes from synthetic documents or
anonymised examples that users submit, never from real data.

This file holds themes, non-goals and the milestone list. It changes by pull request only.
The individual items live as issues, on the
[public project board](https://github.com/users/orthizar/projects/10) (Board by status, Roadmap by milestone).

## Principles

- Most of the value works without a model. Inference is optional, comes later and is not tied to one provider.
- Every imported number reconciles with the document's own totals, or it goes to review.
- Multi-user from 0.3, designed so a hosted service stays possible later without a data-model rewrite.

## Milestones

| Milestone | Theme | Uses a model |
|---|---|---|
| [0.3 Foundations](https://github.com/orthizar/mysium-finance/milestone/1) | Multi-user households, stable OIDC user id, row-level security, Drizzle, pluggable storage, one generic document ingest, parser plug-in contract, anonymiser and synthetic-document generator | no |
| [0.4 Any bank](https://github.com/orthizar/mysium-finance/milestone/2) | ISO 20022 camt.053, CSV mappings per bank, more PDF parsers from contributions | no |
| [0.5 Investments](https://github.com/orthizar/mysium-finance/milestone/3) | Prices for funds and crypto, fee ledger, Revolut crypto | no |
| [0.6 Swiss documents](https://github.com/orthizar/mysium-finance/milestone/4) | eCH-0196 e-tax statement, salary certificate, Pillar 3a, insurer benefit statements | no |
| [0.7 Inference, any provider](https://github.com/orthizar/mysium-finance/milestone/5) | OCR for photos and image-only PDFs, provider adapters (OpenAI-compatible, Anthropic, Ollama), receipts, model fallback for unknown layouts, always with a review step | optional |
| [0.8 Insights](https://github.com/orthizar/mysium-finance/milestone/6) | Model-written insights fed only computed aggregates; claims citing numbers outside the evidence are discarded | optional |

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
