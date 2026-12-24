# Mysium Finance

[![CI](https://github.com/orthizar/mysium-finance/actions/workflows/ci.yml/badge.svg)](https://github.com/orthizar/mysium-finance/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/orthizar/mysium-finance)](https://github.com/orthizar/mysium-finance/releases)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/orthizar/mysium-finance/badge)](https://scorecard.dev/viewer/?uri=github.com/orthizar/mysium-finance)
[![License: AGPL-3.0](https://img.shields.io/github/license/orthizar/mysium-finance)](LICENSE)

Self-hosted personal finance for Swiss bank customers. Upload your bank's PDF statements,
check every parsed value against the original document, and get categorised spending,
budgets, savings goals and investment records — on your own hardware.

- **Exact imports, not guesses.** Statements are parsed from word coordinates and must
  *reconcile*: opening balance + bookings = closing balance. A document that does not add up
  goes to review instead of into your numbers.
- **See what was parsed.** The review view draws a box around every parsed booking on the
  rendered PDF. Tap a booking to find it on the page, or tap the page to find the booking.
- **Categorisation you can trust.** It works in layers: your own rules, then built-in rules,
  then the card's merchant category, then a small classifier whose precision is measured on
  held-out data. Anything uncertain lands in a review inbox, where *Always for this merchant*
  turns one decision into a rule.
- **Budgets, goals, shared costs.** Set monthly budgets per category and track savings goals.
  Link the money friends pay you back to the dinner it was for.
- **Mobile first.** Upload from the iOS share sheet with a Shortcut and a per-device token.

Supported today: **PostFinance**. This covers account statements, Visa and prepaid card bills,
fund savings-plan documents, interest and fee closings, and payment confirmations. More banks
are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

Where this is going: [ROADMAP.md](ROADMAP.md).

## Architecture

Three containers and Postgres, all on [Bun](https://bun.sh):

| Service | What it does |
|---|---|
| `web` | Next.js app with OpenID Connect sign-in. The only service exposed |
| `backend` | Hono API on the internal network, plus `POST /api/ingest` for the share sheet and `POST /api/events` for card payments |
| `worker` | Parsing, categorising and other jobs from a Postgres-backed queue |
| `db` | Postgres. Data plus the job queue |

Originals are stored content-addressed and kept, so any document can be re-parsed when a
parser improves. They live on a local volume or in S3-compatible storage
([Storing originals](docs/architecture.md#storing-originals)). More in [docs/architecture.md](docs/architecture.md).

## Running it

You need Docker, a reverse proxy with TLS, and an OpenID Connect provider (Authentik,
Keycloak, Authelia, Zitadel, …).

1. Register an OIDC client with redirect URI `https://<your-host>/api/auth/callback/oidc`.
2. Copy [`compose.yaml`](compose.yaml),
   [`scripts/postgres-init/10-finance-roles.sh`](scripts/postgres-init/10-finance-roles.sh) (keep its path; it
   creates the database roles) and [`.env.example`](.env.example) as `.env`, all from the same release, then fill
   in `.env`. `FINANCE_ALLOWED_USERS` is required: with it empty, nobody can sign in. It lists usernames
   or `sub:<subject>` entries; the username is display-only, the OIDC subject is the identity.
   On upgrade, existing data is claimed once by the matching username's first sign-in (the
   issuer must equal `OIDC_ISSUER`).
3. `docker compose up -d`, then point your proxy at the `web` service on port 8080. Route
   `POST /api/ingest` to `backend:8080` only if you want share-sheet uploads, and `POST /api/events`
   only if a phone should send card payments.

Upgrading an existing install: [docs/upgrading.md](docs/upgrading.md). **Upgrading from 0.4.0 or earlier
is not automatic:** it needs new database roles and a one-off `migrate` run. Back up first.

Images: `ghcr.io/orthizar/mysium-finance-web` and `ghcr.io/orthizar/mysium-finance-server`.

### iOS share sheet (optional)

```bash
python3 scripts/build-shortcut.py https://finance.example.com   # writes the unsigned shortcut
scripts/sign-shortcut.sh                                         # on a Mac: signs it
```

Mount the signed file into the web container at `FINANCE_SHORTCUT_PATH`, create an upload
token under **Settings**, and import the Shortcut on your phone. The Shortcut asks for the
token on import; it never contains one.

## Development

```bash
bun install
bun run test
bun run typecheck
cd packages/core && bun scripts/check.ts <dir-of-statements>   # parse a folder, report reconciliation
```

`bun scripts/dump.ts file.pdf` prints a PDF as positioned words, which is where every parser
starts; [CONTRIBUTING.md](CONTRIBUTING.md#adding-a-parser) has the checklist for a new bank.

## Privacy

Your statements never leave your server. The app makes no outbound calls, except to your
identity provider and, once you configure it and a household opts in, an inference endpoint of your choice. Never attach
real statements to issues: describe the layout, or make a sample with the
[anonymiser](CONTRIBUTING.md#the-anonymiser), which runs on your machine (PDFs only, not CSV or
camt.053 exports).

## Community

[Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) ·
[Support](SUPPORT.md) · [Security policy](SECURITY.md) ·
[Discussions](https://github.com/orthizar/mysium-finance/discussions) ·
[Releasing](docs/releasing.md)

## License

[AGPL-3.0-only](LICENSE). If you run a modified version as a service for others, you must
offer them its source.
