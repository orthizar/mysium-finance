# Architecture

## Flow of a document

1. **Upload**: through the web app (files, a ZIP, or the camera) or `POST /api/ingest` from
   the iOS Shortcut. ZIPs are expanded. Each file is stored as `<files>/<ab>/<sha256>` and
   deduplicated per user by hash, so uploading a whole export again is safe.
2. **`parse` job**: the worker picks the parser from the bank's filename convention and
   extracts words *with coordinates*. Bank PDFs often have an unusable text stream (one glyph
   per line, reversed order, glyphs drawn twice for bold), so every parser works from
   positions.
3. **Checks**: every statement must reconcile with its own printed totals. A failing document
   is marked *Needs review* and creates no bookings.
4. **`categorise` job**: labels every booking a person has not labelled, in layers (below).
5. Re-parsing a file replaces its statement and bookings in one transaction, so it is
   idempotent. `PARSER_VERSION` is a hash of the parser sources, so any parser change makes older
   parses show as outdated without a manual bump.

Documents that only confirm money already shown on a statement (single-booking
confirmations, fund trade confirmations, interest closings) are kept as **evidence** and
never create bookings. Counting them would count the money twice. Fund data goes to `trades`
and `holdings`.

### Fee ledger

Investment costs go to a separate `fees` table: the commission on a fund purchase and the
quarterly custody fee, in positive Rappen. Like trades, fees are evidence. The money already
left the account as a statement booking, so a fee is never a booking and is never added to
bookings or spending totals; it only says what part of that money was a cost.

- Only a document that reconciles writes fees. A document in *Needs review* writes none.
- A fee's dedupe key is its trade's key (kind, date, ISIN, units, total), the depot number,
  the fee kind and a sequence number inside the document, never the file. The same document
  uploaded twice counts once; two identical fees in one document, or in two depots, stay apart.
- The depot number is read where a line says `Depot-Nr.` or `Depotnummer`, and stored on the
  fee. Without one, the same fee on the same day in two different files is taken to be one
  re-issued document, as trades are.
- Migration `006_fees.sql` backfills fees from trades already stored, with the same rules.

`GET /v1/fees` returns totals per year and kind (summed as bigint in `totalFees`). Each `amount` is integer Rappen as a string
(a bigint sum), like the totals of `/v1/summary/monthly`; convert with `Number()` or `BigInt()`.

## Categorising

| Layer | Source | Confidence |
|---|---|---|
| Transfers between own accounts, card top-ups and payments | text patterns, own account numbers, `FINANCE_OWN_NAMES` | 1 |
| The user's rules | merchant/text substring → category | 1 |
| Built-in rules | well-known Swiss merchants | 0.95 |
| Card merchant category | the category text printed on card bills | 0.9 |
| Direction heuristics | salary = money from one source in ≥ 4 months, each over CHF 500 | 0.9 |
| Classifier | multinomial naive Bayes on merchant and text tokens | measured |

The classifier is evaluated on every run. It trains on 4/5 of the rule labels and measures
precision on the held-out fifth, counting only predictions above the threshold (default 0.8).
The result is shown in the review inbox. Below the threshold, a booking stays uncategorised
for a person to decide.

Categories are a fixed two-level preset modelled on the Swiss household budget survey
(HABE), so year-over-year comparisons stay stable.

## Job queue

A `jobs` table in Postgres. Workers claim with `FOR UPDATE SKIP LOCKED` and hold a 10-minute
lease. An expired lease returns the job to the queue, and failures retry with backoff. Each
job has a `requires` column (`cpu` or `llm`), so inference jobs can wait while the inference
endpoint (for example, a laptop) is offline, without blocking anything else.

## Money

All amounts are integer Rappen (`bigint`). Floats never touch money.

## Security model

- Only `web` is exposed. It talks to `backend` server-side with a shared internal token and
  the signed-in username; the browser never sees that token.
- `POST /api/ingest` is the only backend route meant for exposure. It takes per-device
  tokens, which are stored hashed, revocable, rate-limited and size-limited.
- Sign-in is OpenID Connect with an explicit allow-list (`FINANCE_ALLOWED_USERS`).
