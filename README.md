# Mysium Finance

[![CI](https://github.com/orthizar/mysium-finance/actions/workflows/ci.yml/badge.svg)](https://github.com/orthizar/mysium-finance/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/orthizar/mysium-finance)](https://github.com/orthizar/mysium-finance/releases)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/orthizar/mysium-finance/badge)](https://scorecard.dev/viewer/?uri=github.com/orthizar/mysium-finance)
[![License: AGPL-3.0](https://img.shields.io/github/license/orthizar/mysium-finance)](LICENSE)

Self-hosted personal finance for people in Switzerland. Upload your bank statements, check every
parsed value against the original document, and get categorised spending, budgets, savings goals
and investment records on your own hardware.

![Overview on a desktop: spending this month against the usual, where the income went, and the account balance](docs/images/overview.png)

<img src="docs/images/transactions-phone.png" alt="Transactions on a phone, grouped by day" width="300">

*Screenshots use invented data.*

## What it does

**Import**

- **One upload path** for everything: PDFs, ISO 20022 camt.053, CSV, a ZIP export or a photo, from
  the web app or the iOS share sheet. Files are recognised by their content and uploading the same
  file twice does nothing.
- **Exact imports, not guesses.** A statement must *reconcile* with its own printed totals (opening
  balance plus bookings equals closing balance). One that does not goes to review and books nothing.
- **PostFinance PDFs:** account statements, Visa and prepaid card bills, fund savings-plan
  documents, interest and fee closings, and payment confirmations.
- **Year-end account statements** as PDF from Clientis, Valiant and Raiffeisen.
- **Yuh PDFs:** monthly account statements and the overview across currencies, each currency in an
  account of its own.
- **Any bank by camt.053 or CSV.** For CSV you describe the export once (Settings, CSV mappings); it
  needs opening and closing balances to be accepted.
- **Swiss documents:** the eCH-0196 e-tax statement, the salary certificate (Lohnausweis), the Pillar 3a
  contribution certificate (the federal form) and the benefit statements of two health insurers
  (Visana, SWICA), with franchise progress where printed. They
  are evidence: they never create bookings.
- **Investment documents:** Swissquote dividend, interest and portfolio documents and Revolut's
  crypto statement are read for distributions and holdings. Revolut's crypto CSV export gives buys,
  sells and their fees ([what it can and cannot tell](packages/core/src/parsers/revolut/crypto_csv/README.md)).
  They never create bookings.
- **Scans and photos** of account statements are read locally with Tesseract, and are booked only
  after you have compared them with the image and confirmed. A scan books one currency; a statement
  with several needs the original file.
- **See what was parsed.** For PDFs with a text layer, a box is drawn around every parsed booking
  on the rendered page.
- **Payments from the phone** (optional): an iPhone automation sends each Wallet card payment. It
   counts at once as unconfirmed, and once a statement lists it, it is still counted once.

**Everyday use**

- **Four screens:** Overview, Insights, Transactions and Documents, in light and dark, on a phone or
  a desktop. Filter, sort, categorise in bulk and export bookings as CSV.
- **Categorisation in layers:** your own rules, built-in rules, the card's merchant category, then a
  small classifier whose precision is measured on held-out data. The rest waits in a review inbox,
  where *Always for this merchant* turns one decision into a rule.
- **Budgets, goals, savings rate and shared costs.** Link the money friends pay you back to the
  dinner it was for.
- **Households.** Several people in one instance, with shared and private accounts, enforced a
  second time by Postgres row-level security. Health insurer statements and salary certificates are
  private to whoever uploaded them unless that person shares them; documents uploaded before this
  default keep the visibility they had. A Swissquote or Revolut document that names a private
  account becomes private too.
- **Investments:** fund holdings, a fee ledger, and prices from statements, manual entry or CSV
  import. Crypto holdings come from the Revolut crypto statement, or from a crypto export you mark
  as all-time; price quotes can come from Kraken.
- **Deleting a document** removes what only it showed, and then the stored original.

**Optional model features (off by default)**

With an OpenAI-compatible, Anthropic or Ollama endpoint of your choice, and only for households that
switch it on: read a **receipt** photo and split a booking by its lines; suggest a result for a PDF
no parser knows (shown with checks, never bookable); and suggest categories (stays off until you
have measured it on your own bookings). Every answer waits for a person.

### How far it has been tested

The automated tests use synthetic documents only. Some parsers have also been checked locally
against real documents; [the roadmap lists the results](ROADMAP.md#tested-on-real-documents). Treat
these as untested on real data: camt.053 and CSV exports, Pillar 3a certificates of providers other
than the one insurer tried, booking a scanned statement, receipts and every model provider, and
Kraken prices. On one real scan of a salary certificate, OCR misread the amounts and the document
went to review ([#68](https://github.com/orthizar/mysium-finance/issues/68)). Reports and
[anonymised samples](CONTRIBUTING.md#the-anonymiser) are very welcome
([#59](https://github.com/orthizar/mysium-finance/issues/59)). More banks are welcome too, see
[CONTRIBUTING.md](CONTRIBUTING.md).

## Quickstart

You need Docker with Compose, a reverse proxy with TLS, and an OpenID Connect provider (Authentik,
Keycloak, Authelia, Zitadel, …).

1. Register a confidential OIDC client with redirect URI
   `https://<your-host>/api/auth/callback/oidc`.
2. Take these from the same [release](https://github.com/orthizar/mysium-finance/releases), keeping
   the paths: [`compose.yaml`](compose.yaml),
   [`scripts/postgres-init/10-finance-roles.sh`](scripts/postgres-init/10-finance-roles.sh) (creates
   the database roles) and [`.env.example`](.env.example), saved as `.env`.
3. Fill in `.env`: `AUTH_URL`, `AUTH_SECRET`, the `OIDC_*` values, `FINANCE_ALLOWED_USERS`,
   `FINANCE_INTERNAL_TOKEN`, the three database passwords and `FINANCE_OWN_NAMES`. With
   `FINANCE_ALLOWED_USERS` empty, nobody can sign in.
4. `docker compose up -d`. A one-shot `migrate` service sets up the database, then the app starts.
5. Point your proxy at `web` (published on `127.0.0.1:8080`), sign in and upload a statement.
6. Only for uploads from a phone's share sheet or its card payments: route `POST /api/ingest` or
   `POST /api/events` from your proxy to `backend:8080`.

Backing up and restoring: [docs/backup.md](docs/backup.md).
Upgrading an existing install: [docs/upgrading.md](docs/upgrading.md). **Upgrading from 0.4.0 or
earlier is not automatic:** it needs new database roles and a one-off `migrate` run. Back up first.

Images are `ghcr.io/orthizar/mysium-finance-web` and `ghcr.io/orthizar/mysium-finance-server`,
signed, with an SBOM and provenance ([how to verify](docs/releasing.md)).

## Configuration

Everything is set in `.env`; [`.env.example`](.env.example) documents each setting.

| What | Settings | Default |
|---|---|---|
| Sign-in and access | `AUTH_*`, `OIDC_*`, `FINANCE_ALLOWED_USERS` | required |
| Secrets and database | `FINANCE_INTERNAL_TOKEN`, `POSTGRES_PASSWORD`, `FINANCE_OWNER_PASSWORD`, `FINANCE_APP_PASSWORD` | required |
| Own-transfer detection | `FINANCE_OWN_NAMES` | none |
| Storage of originals | `FINANCE_STORAGE` (`local` or `s3`), `FINANCE_S3_*` | `local` volume |
| Crypto prices | `FINANCE_PRICES_CRYPTO` (`off` or `kraken`) | `off` |
| Exchange rates | `FX_SYNC` (`on` or `off`), `FX_API_URL`, `FX_PROVIDER` | `on`, `https://api.frankfurter.dev`, `ECB` |
| Model inference | `FINANCE_LLM_*`, then a switch under Settings, Household | off |
| OCR | `FINANCE_OCR*` (needs a Compose override, see `.env.example`) | on, `deu+fra+ita+eng` |

The application does not encrypt originals. Use an encrypted volume or server-side encryption on the
bucket, and back up the files together with the database
([Storing originals](docs/architecture.md#storing-originals)).

### iOS share sheet (optional)

```bash
python3 scripts/build-shortcut.py https://finance.example.com   # writes the unsigned shortcut
scripts/sign-shortcut.sh                                         # on a Mac: signs it
```

Mount the signed file into the `web` container at `/data/shortcut/mysium-finance.shortcut`. The
shortcut posts to `POST /api/ingest`, which the web app does not serve: route that one path in your
proxy to `backend:8080` (the proxy must share a Docker network with it). Then create an upload token
under **Settings** and import the shortcut on your phone. It asks for the token on import and never
contains one.

## Architecture

All on [Bun](https://bun.sh), with Postgres:

| Service | What it does |
|---|---|
| `web` | Next.js app with OpenID Connect sign-in |
| `backend` | Hono API on the internal network, plus `POST /api/ingest` and `POST /api/events` |
| `worker` | Parsing, OCR, categorising and other jobs from a Postgres-backed queue |
| `migrate` | Runs the database migrations once at each start, then exits |
| `db` | Postgres: data and the job queue |

Originals are kept, content-addressed, so a document can be re-parsed when a parser improves. More in
[docs/architecture.md](docs/architecture.md).

## Development

```bash
bun install
bun run test
bun run typecheck
cd packages/core && bun scripts/check.ts <dir-of-statements>   # parse a folder, report reconciliation
```

`bun scripts/dump.ts file.pdf` prints a PDF as positioned words, which is where every PDF parser
starts; [CONTRIBUTING.md](CONTRIBUTING.md#adding-a-parser) has the checklist for a new bank.

## Privacy

Your data is stored on your own server (or in the S3 storage you configure). The app talks to your
identity provider and, while it holds money in a currency other than CHF, to
[Frankfurter](https://frankfurter.dev) for daily exchange rates: a currency, a date range and the
rate source, no amounts, accounts or identifiers. `FX_SYNC=off` stops it, and `FX_API_URL` points
it at your own instance. Beyond that it talks only to what you switch on: your S3 endpoint,
Kraken's public price ticker, and your inference endpoint, for households that opted in. With a
hosted inference provider, documents leave your server. Never attach real statements to issues: describe the layout,
or make a sample with the [anonymiser](CONTRIBUTING.md#the-anonymiser), which runs on your machine
(PDFs only, not CSV or camt.053 exports).

## Community

[Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) ·
[Support](SUPPORT.md) · [Security policy](SECURITY.md) ·
[Discussions](https://github.com/orthizar/mysium-finance/discussions) ·
[Releasing](docs/releasing.md)

## License

[AGPL-3.0-only](LICENSE). If you run a modified version as a service for others, you must
offer them its source.
