# Architecture

## Flow of a document

1. **Upload**: through the web app (files, a ZIP, or the camera) or `POST /api/ingest` from
   the iOS Shortcut. Both use one ingest service
   ([RFC 0004](rfcs/0004-generic-document-ingest.md)): content is recognised by its bytes (PDF,
   JPEG, PNG, WebP, HEIC, camt.053 and other XML, CSV, ZIP), a file may be 50 MB, and a ZIP is
   expanded one level. All archives of one request together may unpack to 1,000 entries and
   500 MB, at most 100:1 per entry, and no entry past the size it declares. Each file is stored under
   `<ab>/<sha256>` (see [Storing originals](#storing-originals)) and deduplicated per household by
   hash, so uploading a whole export again is safe.
2. **`parse` job**: the worker extracts words *with coordinates* and asks every parser's
   `detect`. A parser with confidence 0.8 or more and a lead of over 0.1 wins; with no such
   parser the bank's filename convention decides. Bank PDFs often have an unusable text stream
   (one glyph per line, reversed order, glyphs drawn twice for bold), so every parser works from
   positions. `files.state` says where a document stands: `parsed`, `review`, `unrecognised`
   (no parser claims it) or `held` (XML or CSV waiting for a parser or mapping). Everything but
   `parsed` or `archived` is listed under *Needs review*. A document nothing was booked from can
   there be given a type ("this is a …": that parser is forced, stored in `files.detection` as the
   user's choice, gated by the same checks) or be kept as a document (`archived`: never parsed
   again unless a type is picked or it is moved back to review).
3. **Checks**: every statement must reconcile with its own printed totals. A failing document
   is marked *Needs review* and creates no bookings.
4. **`categorise` job**: labels every booking a person has not labelled, in layers (below).
5. Re-parsing a file replaces its statement and bookings in one transaction, so it is
   idempotent. Each parser's version is a hash of its module, the code it imports and the host's
   reconciliation rules, so a change makes the parses it affects show as outdated without a manual
   bump. Parsers are plug-ins ([RFC 0005](rfcs/0005-parser-contract-and-synthetic-documents.md)).
   What a person entered about a booking (a hand-set category, a payback link) is put back on the
   new one. Where that booking cannot be told apart from others, or the parse books nothing, it
   waits in `reparse_carry` until a later parse can place it; nothing is guessed.

Documents that only confirm money already shown on a statement (single-booking
confirmations, fund trade confirmations, interest closings, salary certificates, Pillar 3a certificates, e-tax
statements) are kept as **evidence** and never create bookings. Counting them would count the money twice. Fund data goes to `trades`
and `holdings`. These and `fees` are kept twice when both documents print a depot number and the
numbers differ, or they are private to different members. Without a number, a trade or fee is the
same row when its content is, a holding when date and security are. A fee with a number and one
without are two rows.

## Web app

`packages/web` has four screens (Overview, Insights with Spending, Investments and Fees, Transactions,
Documents), plus Upload, the review inbox and Settings. Server components read the backend directly;
client components call `/api/v1/...` on web, which proxies server-side. The month facts
(`GET /v1/insights`) are fixed sentences built from computed category totals (`core/src/insights.ts`);
no model writes them. The same module can reject text that cites a number outside those facts, for
a later model-written version that does not exist yet.

## CSV exports

A CSV export has no layout of its own, so the household describes it in a *mapping* (Settings, CSV
mappings; `/v1/csv-mappings`): columns, formats, and the cells holding the opening balance, the closing
balance and the account. The form tests a mapping against a sample that is not stored. At upload the
file is kept only if a mapping reconciles it: the one picked in the upload form, else the only one
that does. Exports without a running balance column are rejected.

## Storing originals

The original documents sit behind the `BlobStore` interface (`packages/core/src/storage`,
[RFC 0003](rfcs/0003-storage-interface.md)). Blobs are content-addressed by SHA-256 under the key
`<ab>/<sha256>`; a blob is reachable only through a `files` row, read under row-level security.

| `FINANCE_STORAGE` | Where | Settings |
|---|---|---|
| `local` (default) | files under `FINANCE_FILES_DIR` (`/data/files`), written to a temporary name, flushed and renamed | backend and worker must share the directory |
| `s3` | objects in an S3-compatible bucket, path-style | `FINANCE_S3_ENDPOINT`, `_BUCKET`, `_ACCESS_KEY_ID` and `_SECRET_ACCESS_KEY` (or their `_FILE` variants); optional `_REGION` (`us-east-1`) and `_PREFIX` |

The backend and the worker refuse to start on a missing or ambiguous setting, and when the store
cannot be used: the directory is created if needed and a file written and removed in it (it must be
writable by uid 99), or one key of the bucket is listed, which proves the endpoint, the credentials
and the bucket but not the right to write. With S3 they therefore need the server to be up; Compose
restarts them until it is.

The server image also refuses to start when `/data/files` has no volume or bind mount (originals
would live in the container and be lost with it), and warns for another `FINANCE_FILES_DIR` outside
a mount. This is the image's `FINANCE_VOLUME_DIR`; outside the image it is unset and nothing is asked.

An upload is written to the store before its database transaction opens, so a slow bucket holds no
connection; a failure there is only logged. Inside the transaction `putBlob` looks again under the hash's lock (see Deleting a file).

**Encryption at rest is the operator's layer.** The application does not encrypt originals: use an
encrypted volume (LUKS, FileVault, ZFS) locally, or server-side encryption on the bucket (SSE-S3
or SSE-KMS). The driver sends no encryption headers, so the bucket's default applies.

**Moving between drivers.** `storage:copy --from local --to s3` (or the reverse) copies every blob
under the same key, checks each source blob against its hash, deletes nothing and can be repeated.
With Compose, after filling in the `FINANCE_S3_*` settings:

```bash
docker compose run --rm worker storage:copy --from local --to s3
# set FINANCE_STORAGE=s3 in .env
docker compose up -d
docker compose run --rm worker storage:copy --from local --to s3   # uploads made in between
```

It exits non-zero if any blob failed, and names it. Back up the bucket (or the volume) together
with the database.

**Deleting a file.** `DELETE /v1/files/:id` (the button on a document) removes the `files` row and, by
cascade, its parses, statements, bookings, trades, holdings, fees and payback links. Any member who
sees the file may delete it, except when it holds rows private to another member (a cascade ignores
row-level security, so the request is refused with 409 `others_private`; the same when a payback
link of one of its bookings points to or from another member's private one). Accounts stay. A booking,
trade or fee that another document also shows was stored once, so the same transaction queues a parse
of those documents (`files_supporting`) and it returns. A parse keeps the categories the user set and
the payback links of the bookings it replaces; those of the deleted file's own rows go with it.

**One bucket or directory per instance.** An instance knows only its own database. Two instances
(production and staging, say) on the same bucket and `FINANCE_S3_PREFIX`, or the same directory, will
delete each other's originals when a file is deleted in one of them. Give each its own, and point a
copy of the database at a copy of the store.
The same transaction queues a `blob-delete` job, so the original goes only after the deletion has
committed, and only if no household has a `files` row with its hash (`blob_referenced`, a definer
function of migration 013 that only the worker may call, and that raises rather than answer when it
cannot see every row). An upload holds a shared advisory lock on the hash until its row commits; the
deleter needs that lock exclusively. Every code path that stores an upload must go through `putBlob`
(`packages/server/src/blob-gc.ts`).

**Scrub.** Once a week the worker queues a `scrub` job (`packages/server/src/scrub.ts`). It lists the
store, compares it with the hashes of all households' files and

- counts blobs no file names that are older than a day and logs their hashes. **It never deletes,
  repairs or overwrites a blob**: an unknown blob may belong to another instance or to an upload made
  after the backup the database was restored from. Remove orphans by hand;
- reports files whose blob is missing, and re-hashes a random sample of 50 (plus last run's corrupt
  ones) and reports mismatches. It never repairs or removes either: restore them from a backup.

`GET /v1/status` returns the last run to **household admins only** as `storage` (absent for other
members, null before the first run): `checkedAt`, and `missing`, `corrupt` and `unchecked` as the
id and name of the caller's own visible files. Settings shows it under "Stored documents". Nothing
instance-wide is returned (no orphan count, no totals), because it would tell one household what
others store; the operator reads the worker's log. A finding on a member's private document is shown
to that member only if they are an admin. To run it now, insert the job:
`insert into jobs (kind, payload) values ('scrub', '{}')`.

## Payments from the phone, and booking sources

[RFC 0010](rfcs/0010-payment-events.md). `booking_sources` holds every sighting of a payment
(statement, camt.053, CSV, receipt, confirmation, Wallet or notification event); `transactions` stays the one row
lists and totals read. Triggers keep the file and receipt sources, so no path that writes or
deletes a booking can forget them.

`POST /api/events` takes a token of scope `events` (an `upload` token is refused, and the other way
round), at most 4 KB, rate limited, its body never logged. A Wallet transaction is `source` (`wallet`), `occurredAt`
(ISO 8601 with offset), `amount` (text; never a JSON number), `merchant`, `card`, optionally
`currency`; an `Idempotency-Key` header is optional (without it, equal content is one request).
What is not understood is counted, not stored. A card is assigned to an account once (Settings).

A notification is `source` (the app: PostFinance, TWINT or Wallet), `title`, `subtitle`, `body` and
`occurredAt` ([setup](notification-capture.md)), read by fixed wordings (`events.ts`). One payment is
reported up to three times, so `payments.ts` groups events before anything is matched, from the
stored events alone (so the order of arrival does not matter): Wallet and card notification of one
account, amount and currency within five minutes; then each "Debit booked" with the oldest card,
Wallet or TWINT payment of up to four days before (not one the person deleted, nor one a statement
booked more than two days before the notice). On a shared account, alike notices of different
members within ten minutes are one: each member's copy stays private and books on its own until a
statement line names the one that stands for them, and only that one competes for lines. A card
credit books nothing; a lone debit of its amount beside it is named "Payment to own card", which the
categoriser reads as a transfer. A notification's content hash is keyed with the internal token, as
the text can hold a balance. A booking takes one event of each kind
(`booking_sources.notice`), and merge, split, keep and delete act on all of them. A TWINT name notice
books nothing; it names the credit beside it when there is exactly one.

An event books an **unconfirmed** transaction (`file_id` null), private to its sender. `settle`
(`packages/server/src/settle.ts`) matches events with statement lines of the same account, amount
and currency, dated at most a day before to 7 days after (a day either side of a printed purchase
date; for a "booked" notice, booked up to 2 days before it to 1 after), and runs after every parse,
deletion, privacy change and event. It gives the same result in
any order:

- It pairs one event with one line only when that is certain: one of each, or events and lines that
  cannot be told apart.
- A row with `held` set is listed and not counted: `duplicate` (lines could be it, not guessed),
  `uncovered` (statements cover its days up to 7 after and do not contain it), `foreign` (not in
  the currency of its account).
- A card is assigned to a number. The event goes to that number's account in the event's currency
  ([RFC 0012](rfcs/0012-foreign-currency-accounts.md)); the person may still merge it into a line
  of the same number in another currency. Receipts and payment confirmations are matched only with
  bookings of their own currency.
- A line dated before the purchase is never taken without the person.
- The person merges, splits, keeps or deletes. Splitting or keeping ends automatic matching; a
  merged line is remembered by its dedupe key and taken again when its file is read again.
- A receipt is never published by a match: a private one goes back to review on a shared line.
- A new event re-checks only events of its account and amount near its date.
- A line that goes (re-read, deleted file) leaves the event unconfirmed again, with its category,
  payback links and receipt.

The bank's text is never changed. The phone's merchant name and purchase date go on a statement
booking only when everybody who sees the booking may see the event; events are private to their
sender, so on a shared account the row keeps the statement's name.

## E-tax statements (eCH-0196)

The XML of a Swiss e-tax statement is taken from the PDF's attachment, else from its PDF417 barcode
sheets (`pdftoppm` renders them, `zxing-wasm` decodes them from the WASM file in `node_modules`,
never from a CDN). A PDF that carries it is parsed as `ch.ech0196` whatever its name. It is
evidence, never bookings. Its holdings are stored beside the bank's own (`holdings.source`), and
nothing of another document is deleted: whoever reads holdings goes through `effectiveHoldings`
(`packages/server/src/holdings.ts`), which counts the tax statement instead of the bank's row of the
same date, depot and ISIN. Attached files are read in a subprocess with a memory limit. Without `pdftoppm` (`WITH_OCR=false`) only attached XML is read. See the
[parser's README](../packages/core/src/parsers/ch/ech0196/README.md) for the checks.

## Scans and photos (OCR)

Photos (JPEG, PNG, HEIC, WebP) and image-only PDFs go through an optional OCR step in the
`parse` job (`packages/core/src/ocr.ts`). It runs only when a PDF has no text layer, never for
a PDF that has one.

- **Shaded boxes are whitened.** A scanned PDF page is rendered in grey, and the background of
  form and table cells set in grey (often a halftone) is removed before recognition
  (`ocr-shading.ts`); pixels outside such a box are not changed. Photos are read as they are.
- **Same output as the PDF extractor.** The engine returns words with boxes; they are scaled
  to PDF points (300 dpi assumed for photos) into the same `PdfText`, so parsers are untouched.
  Words below Tesseract confidence 30 are dropped, which makes totals fail rather than guess.
- **Booked only after a person confirms** (RFC 0009, `packages/server/src/scan.ts`). Only account
  statements: card bills, proofs, trades, fees and holdings read by OCR never book. All checks must
  pass (one against a printed total), with a valid IBAN, a period, both balances, every booking
  dated inside the period, no stored statement or booking in that period, and chaining balances
  with an adjacent statement. The user compares the lines with the image and presses *Book from
  scan* (a new account number is confirmed separately). `files.ocr_confirmed` holds a hash of what
  was confirmed: a reparse books again only for the same reading.
- **The text original wins.** A camt.053 or CSV statement that holds a scanned one's bookings
  (`statements.via_ocr`: its period covers the scan's, or the balances are equal and the bookings
  are inside it, or every booking matches by date and amount) deletes them and books its own, in
  one transaction. A text PDF does so only after a person confirms, since it may be a scan with a
  text layer. Otherwise it waits in review, and is read again as soon as the scan's bookings are
  gone (a database trigger, migration 022). A hand-set
  category or payback link moves when date and amount name exactly one booking, else it is listed.
  De-duplication of scans never compares booking texts. Before rolling back to a version without
  this, delete the booked scan files or remove their bookings.
- **Read scans again** (documents page) reads photos and image-only PDFs waiting in review once
  more, for files stored before OCR existed. It books nothing.
- **Optional and local.** The engine is the `tesseract` CLI plus poppler's `pdftoppm`
  (and `heif-convert` for HEIC), run as subprocesses; no document content leaves the machine.
  If they are missing, or `FINANCE_OCR=off`, scans get the review note "OCR engine not
  available". The Docker image installs them unless built with `--build-arg WITH_OCR=false`.
  `FINANCE_OCR_LANGS` sets the languages (default `deu+fra+ita+eng`).
- **Bounded.** Pages are rasterised and read one at a time, one subprocess at a time, with
  one Tesseract thread; pages are rendered at 300 dpi for the size pdf.js read, but always with
  `pdftoppm -scale-to`, so the longest raster side stays within 4000 px whatever page box poppler
  uses, and the dpi is read back from the rendered PNG; each subprocess is killed after 120 s, and all OCR of
  one document stops after 8 minutes, inside the parse job's 10 minute lease, so another worker
  never claims a file that is still being read. A scan over `FINANCE_OCR_MAX_PAGES` pages
  (default 20) is not read and goes to review with a note. Only PNG, JPEG, HEIC/HEIF and WebP
  reach the engine, and only when the file's magic bytes match its declared type and its header
  says at most 40 megapixels (read without decoding; for HEIF the size of the primary item,
  which is what libheif decodes). A HEIC is decoded by `heif-convert` under a 1 GiB address-space
  limit, and the decoded PNG is checked against the same 40 megapixels before Tesseract sees it.
  Any other file, and any OCR failure, ends as a review parse with a note.
- **Preprocessing not adopted.** Deskew and contrast (ImageMagick) were tried on synthetic
  skewed pages and did not change Tesseract's result, which already handles small skew, so
  they stay out until a real scan needs them.
- Tests render synthetic pages with `pdftoppm`; the engine tests skip when Tesseract is absent.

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
  fee and the trade. Without one, the same fee on the same day in two different files is taken to be
  one re-issued document, as trades are. A fee with a number and one without are both kept, as a
  possible duplicate.
- Migration `006_fees.sql` backfills fees from trades already stored, with the same rules.

`GET /v1/fees` returns totals per year and kind (summed as bigint in `totalFees`). Each `amount` is integer Rappen as a string
(a bigint sum), like the totals of `/v1/summary/monthly`; convert with `Number()` or `BigInt()`.
It also returns every fee (`items`) and the depot numbers seen (`depots`); the web page `/insights/fees`
shows them.

A member can choose the depot of a fee whose document prints none (`PUT /v1/fees/:id/account`).
The choice is stored on the file (`files.fee_depots`, keyed by the fee dedupe key), so it survives
a re-parse, including one that writes no fees for a while; it goes when the file is deleted. The
dedupe key does not change, so this adds no row. Depot numbers that differ only in punctuation are
one depot.

A fee without a printed depot may also exist with one (same trade, kind and sequence number). It
can be the same fee or another depot's, so it is counted and flagged as a possible duplicate. It is
left out of the totals only when a member assigned it to that depot. For a shared fee the picker
offers only depot numbers the household can already see.

The order of parsing does not matter: a numbered and an unnumbered row of one fee are both kept, and
the unnumbered one counts, with the hint, until a member assigns it to the numbered one's depot.

## Prices

Holdings are valued with the newest price known (RFC 0007). Fund prices come only from holdings
statements, manual entry and CSV import; nothing fetches them. Crypto prices can come from Kraken's
public ticker: `FINANCE_PRICES_CRYPTO=kraken` (default `off`). The worker then asks every 15 minutes
for all pairs (never for particular ones) and stores the CHF price of the coins each household
follows. `price_households_due`, a `security definer` function returning household ids only, is how
it finds them. A failed fetch keeps the last price and is shown per coin; old prices are marked stale.
Unit prices are exact decimals in CHF; a value is `round(units × price × 100)` in SQL, integer Rappen.
Prices never create bookings.

## Exchange rates

RFC 0012. Amounts stay in their account's currency; francs are computed when read, by the view
`transactions_chf` (migration 030, `amount_chf` null without a rate, rounded per booking half away
from zero). The rate of a booking is the newest within the 10 days up to and including its date,
among the rates members entered (`fx_rates`, `PUT /v1/fx/rates`; CHF per one unit) and the synced
daily history (`fx_history`, instance-wide, read-only to members), where a synced rate is dated by
its publication; on the same day the entered rate wins. An entered rate is shared, or private to its
author and then converts only that member's private bookings.

Every franc total reads the view and returns what it left out as `unconverted`
(`[{ currency, amount, count }]`, each in its own currency). A booking netted with a payback (or an
expense with its paybacks) is left out as a whole when one of them has no rate. A test
(`totals-read-francs.test.ts`) fails the build on a sum over `transactions.amount`; a sum within one
account says `own currency`.

Balances stay in their account's currency; the franc total converts each at its own day's rate
(`fx_rate_on`, migration 033, which the view uses too), so franc balances do not add up from the
bookings. An account without a rate on a day shown is left out of the whole line and named.

**Sync** (`packages/server/src/fx-job.ts`, `FX_SYNC`, `FX_API_URL`, `FX_PROVIDER`). One `fx-sync`
job for the instance, queued by the worker daily and after an import with older dates, only while
there is foreign money. The worker runs it in a loop beside the job loop. It learns the earliest day
per currency through `fx_needs()` (currency and date, nothing else), asks Frankfurter for the days
not yet stored, newest first, a year per request and 12 requests per run (the rest follows with the
next run), and never changes a stored day. A day is stored once the answer holds a publication on or
after it, and only with one at most 9 days older. A failed, malformed or empty answer stores nothing,
does not stop the other ranges, is retried by the queue and is listed on the jobs screen for people
with foreign money; they cannot retry it themselves, since it is the instance's.

## Categorising

| Layer | Source | Confidence |
|---|---|---|
| Transfers between own accounts, card top-ups and payments | text patterns, own account numbers, `FINANCE_OWN_NAMES` | 1 |
| The user's rules | merchant/text substring → category | 1 |
| Built-in rules | well-known Swiss merchants | 0.95 |
| Card merchant category | the category text printed on card bills | 0.9 |
| Direction heuristics | salary = money from one source in ≥ 4 months, each over CHF 500; such pay also wins over a built-in expense rule (a school or hospital employer), except cash paid in; for insurer, tax office and retail (groceries, furnishing and DIY, pharmacy, shopping) rules only when the booking text says it is pay | 0.9 |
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

## Model inference

Optional and off by default (RFC 0006). `packages/core/src/inference` holds one contract
(`complete`, `vision`, `available`) and three adapters over `fetch`: `openai` (and compatible servers), `anthropic` and `ollama`.
Receipt photos and the suggestions (below) call one.

**Every switch that applies is required** before a document leaves the server:

1. The operator sets `FINANCE_LLM_PROVIDER` and its settings (`.env.example`). A half-set configuration stops the start. Only
   the worker is given the key; the backend reads the address and the model names, to show them.
2. An admin of the household switches it on under Settings, Household (`households.llm_enabled`, migration 020).
3. Members have their own switch (`memberships.llm_enabled`; leaving the household drops it). It is required of the owner of
   anything private the document concerns (a private file, a private account it feeds, or one whose number a parse read), and of
   the uploader unless a clean parse booked it (a scan, an unknown layout, a parse in review). No known uploader: not sent. A file
   whose parse predates migration 020 did not record every account it read, and is not sent until it is parsed again.

Both switches are written only by definer functions. They are not tied to the address: they stay on when the operator names
another provider, and the confirm dialog says so.

The worker runs `llm` jobs in a second loop (`packages/server/src/llm.ts`), longest waiting first. A job's payload names one
document (`fileId`), and it sends nothing else. It is claimed only while `available()` answers (cached 30 s) and
`llm_file_allowed` says yes, so otherwise jobs wait without spending attempts, and `consented` asks again before every call.
Rate limit and overload (429, 503, 529) cost no attempt, close the gate and delay the job twice as long each time in a row (30 s
up to 4 h). Any other `Unavailable` (network, timeout, other
5xx, 401/403/404) is free if the provider then fails the check too; if it still answers, the job is at fault and spends an
attempt, so it cannot be retried forever.
`BadAnswer` (refusal, truncation, invalid JSON, schema mismatch, a rejected request, a response over 4 MiB) spends one. The
host checks every answer against the schema. Redirects are refused, no tools are offered to the model, and keys, prompts,
answers and provider error bodies are not logged. An answer is a suggestion for review: there is no path from it to a booking.
A feature records the model and a prompt version with what it derives.

### Suggestions (issue #24)

A person asks; the answer goes to `suggestions` (migration 025), which no total or booking reads. A row is visible exactly as
far as the file and booking it is about.

* **Unknown layouts.** For a PDF no parser read, the model is sent the document's text and reports balances and bookings. The
  host checks them: opening plus bookings equals closing, and both balances and every amount are printed in the text. The result
  is shown with these checks. There is no way to book it, whether they pass or not.
* **Categories.** For bookings that neither a rule nor the classifier labelled, one call per document (counterparty, text, card
  hint and amount). A person accepts a suggestion for that one booking; it creates no rule. **Off by default:** `AGENTS.md` wants
  a layer to beat the one above on held-out data, so export labelled bookings, one JSON object per line, and measure:

  ```bash
  psql -At -v household=<household id> -v member=<your user id> -f packages/core/scripts/export-bookings.sql > /path/outside/the/repo.jsonl
  ```

  The export holds that household's shared bookings and that member's own, from documents the opt-ins allow to be sent.

  ```bash
  cd packages/core && FINANCE_LLM_PROVIDER=... bun scripts/measure-categories.ts /path/outside/the/repo.jsonl
  ```

  It holds out every fifth line, and passes when, with at least 50 held-out bookings without a rule, the model answers at least
  30 of those the classifier leaves open, at a precision of at least 80 % and not below the classifier's. The export is real
  data and the measurement sends the held-out part to the provider.

## Money

All amounts are integer Rappen (`bigint`). Floats never touch money.

## Schema

`packages/core/src/db/schema.ts` declares every table in Drizzle and mirrors the result of the SQL
migrations, including constraint names, defaults, checks and indexes (policies and functions are not declared there). Money columns are
`bigint({ mode: "bigint" })`, so a float amount cannot be declared. `finance_app` is declared
with `.existing()`: ops create the role, no migration does. The server's queries use the
typed builder through `db(sql)` (RFC 0002 step 2), and the schema is also the migration generator.
Raw postgres.js remains only for the job queue, the migration runner, the worker's enqueue and
the `/health` ping. `packages/server` takes the operators from `orm`, re-exported by
`@finance/core`, and turns money (`bigint`) into decimal strings with `bigintsToStrings` before
`c.json`, so API responses keep their format. Scoping is `household_id` and `private_to` only
(see Scoping below); the `owner` columns are unused until a later release drops them.

Migrations are still the append-only `NNN_name.sql` files run by `migrate()` under its advisory
lock. `bun run db:generate <name>` diffs `schema.ts` against the single committed
`db/schema.snapshot.json`, writes the next `NNN_name.sql` and replaces the snapshot. The
`schema drift` CI job applies all migrations to a fresh Postgres and compares the result with
what `schema.ts` produces; it runs only when `packages/core/src/db/**` changes.

## Receipts

A PNG, JPEG or HEIC photo is read when a person asks for it on its document page (an `llm` job of kind `receipt`,
`packages/server/src/receipts.ts`; the consent rules above apply, and the file's parse must be
finished, so that any account it names is known). Only the picture is sent: EXIF, GPS and other metadata are removed from JPEG and
PNG, HEIC is sent as such a stripped PNG, and a file that cannot be walked through is not sent. The answer is stored in `receipts` (migration 024) as
evidence that waits for review: it creates no booking, matches none and chooses no category. The person checks the lines, picks
their categories and picks a booking of exactly the total. Applying it requires, in integer Rappen, lines summing to the total
and the total equal to the booking's amount; the booking must be spending, in CHF, and visible to the same people (a shared
photo of one's own upload becomes private with a private booking, a private one of one's own shared with a shared booking). A
booking takes one split. Making an account private or shared moves the receipts applied to its bookings, and their photos.

Spending and insights read the split through the view `receipt_parts`, which counts it only while amount, privacy and kind still
match; a payback is shared over the lines without losing a Rappen. The booking and its category stay as they are. A re-parse
carries the link to the new booking like a hand-set category; deleting the statement leaves the receipt unlinked; deleting the
photo removes the split.

## Integration tests (real Postgres)

The unit tests use fakes for the database. `packages/server/src/*.int.test.ts` run the real
migrations and the server's SQL against a Postgres: the migration runner, `parseFile` for PDF,
camt.053 and CSV (the reconciliation gate, the coverage check and its advisory lock), the CSV
mapping routes, the fee ledger and `/fees`, the `/spending` and `/insights` netting, household
scoping and private accounts, migration 008 on seeded databases, and row-level security (`rls.int.test.ts`). Each suite creates its own database on the server `DATABASE_URL` points to, as a copy of one
migrated and seeded template (`finance_int_template_<hash>`, kept for the next run), and drops it
afterwards; files go to a temporary directory. All data is synthetic.

`DATABASE_URL` is a superuser: it only creates the throwaway databases and the two roles
(`finance_owner`, `finance_app`, created once per cluster when missing, with throwaway passwords),
seeds rows and inspects them. The schema is migrated by `finance_owner`, and every route, job and
identity call of the tests connects as `finance_app`, so the suites run under row-level security
for real.

Without `DATABASE_URL` they skip, with the reason printed, so `bun run test` stays green. To run them:

```bash
docker run -d --name finance-pg -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55432:5432 postgres:17-alpine
export DATABASE_URL=postgres://postgres@127.0.0.1:55432/postgres
(cd packages/server && REQUIRE_DATABASE=1 bun test src/*.int.test.ts)   # or: bun run test
docker rm -f finance-pg
```

CI runs them in the `postgres integration` job (Postgres service pinned by digest) with
`REQUIRE_DATABASE=1`, which turns a missing database into a failure instead of a skip.

## Security model

- Only `web` is exposed. It talks to `backend` server-side with a shared internal token and
  the signed-in identity (`x-finance-iss`, `x-finance-sub`, `x-finance-username`,
  `x-finance-name`; the legacy `x-finance-user` is still sent for one release). The browser
  never sees the token or these headers; client components only call `/api/v1/...` on web.
  `iss` and `sub` are plain printable ASCII; username and name (and the legacy header) are
  percent-encoded with `encodeURIComponent` and the backend decodes them with
  `decodeURIComponent`. Missing, odd, over-long (255) or wrongly encoded values get 401, never
  a forward.
- `POST /api/ingest` and `POST /api/events` are the only backend routes meant for exposure. Both
  take per-device
  tokens, which are stored hashed, revocable, rate-limited and size-limited.
- Sign-in is OpenID Connect with an explicit allow-list (`FINANCE_ALLOWED_USERS`): entries are
  usernames or `sub:<subject>`. A profile without `sub` or username is refused. The session
  holds `iss`, `sub`, username and display name; `preferred_username` (or
  `OIDC_USERNAME_CLAIM`) is display-only and never a key. On the first sign-in after the
  upgrade, a user whose username matches an unclaimed pre-existing row claims it once, only
  when the token's issuer equals `OIDC_ISSUER`.
- **Taking someone's access away.** The allow-list governs the web app only: the backend does not
  read it, so **removing an entry does not stop that person's ingest tokens**, which keep uploading.
  Do both:
  1. Remove the entry and recreate `web` (`docker compose up -d web`). Their sessions end at the
     next request.
  2. Revoke their tokens. If they share a household, an admin removes them under Settings, Household,
     which revokes the tokens. Someone alone in their own household cannot be removed, so the operator
     revokes them in the database (by username, or by `oidc_subject` for a `sub:` entry):

     ```sh
     docker compose exec db psql -U finance -d finance -c \
       "update ingest_tokens set revoked_at = now() where revoked_at is null
          and user_id in (select id from users where username = 'anna')"
     ```
- Identity (RFC 0001, stage 1): the web app sends `x-finance-iss`, `x-finance-sub`,
  `x-finance-username` and `x-finance-name` (username and name percent-encoded). The backend
  resolves them to a `users` row by `(iss, sub)`; the username is display and claim only. A
  migrated, unclaimed user (migration 007 makes one per old `owner`) is claimed once, on the first
  sign-in whose issuer equals the backend's `OIDC_ISSUER` and whose username matches exactly
  (case-sensitive, NFC). **The backend refuses to start without `OIDC_ISSUER`**, since otherwise
  nothing could be claimed and migrated users would get empty households. The household's
  `legacy_owner` keeps a renamed IdP username on the same data and names the household for jobs an
  older backend queued; nothing else reads it.
  Issuers compare equal after dropping one trailing slash (nothing more lenient); when an unclaimed
  migrated user matches by username but the issuer differs, the backend logs one warning per
  (username, issuer) so the operator sees why that sign-in got an empty household. Usernames and
  names containing control, zero-width or bidirectional characters (Unicode `Cc`/`Cf`) are refused
  (a display name is dropped). Look-alike characters from other scripts (a Cyrillic `a` for a Latin
  one) cannot be solved by normalisation: they stay distinct usernames, a known limit. In
  `FINANCE_ALLOWED_USERS`, an entry starting with `sub:` matches only the subject and any other entry
  only the username (trim and NFC on both sides), so a username can never satisfy a `sub:` entry.
  **Residual risk (accepted by RFC 0001):** claiming a migrated user by username means an IdP that
  lets users edit `preferred_username` lets someone take over an unclaimed migrated user's data
  before the real person signs in. Disable username editing at the IdP, and have every migrated
  user sign in once soon after upgrading (a claimed user can no longer be claimed).
  Known behaviours: a migrated user who never signs in keeps their data under the unclaimed row;
  the legacy `x-finance-user` header (removed next release) resolves a user without binding, and
  creates an unbound user for an unknown name.
- Upgrading to 007 or 008: stop the old backend and worker before the new one migrates. Rows an old
  backend inserts meanwhile have no `household_id`: 008 re-runs the stage-1 backfill (creating a
  household for an owner seen since), tags those rows, and then enforces `household_id NOT NULL`
  (jobs excepted). It runs in one transaction: if a row cannot be tagged, nothing is applied and the
  backend does not start.

### Scoping (RFC 0001, stage 2)

What a request may see is decided in one place, `packages/server/src/scope.ts`: for tables with
`private_to` (accounts, files, statements, transactions, trades, holdings, fees) it is
`household_id = ctx.householdId and (private_to is null or private_to = ctx.userId)`, for the others
`household_id = ctx.householdId`. The auth middleware sets the typed context `{ householdId, userId }`
and gives a user with no household (they left or were removed) a new one named after them, as at first sign-in. Every route puts `visible(table, ctx)` in the where
clause of every table it reads, joins or writes, aliases included, so a shared aggregate
(`/spending`, `/insights`, `/summary/monthly`, `/fees`) never counts a booking the caller cannot see.
Rules, budgets, goals, CSV mappings, `own_names` and the classifier evaluation are household
settings, shared by all members; ingest tokens are personal (a member lists and revokes their own,
and a token stops working when its user leaves the household).

In those spending aggregates a linked payback nets its expense, and unlinked money in under an
expense category counts as a refund in that category. Uncategorised money in is neither spending
nor income until someone categorises or links it.

An account is one number in one currency (RFC 0012; CHF unless a parse says otherwise; a currency a
document lists and never used opens none, but covers an existing or later one for that period), and its
privacy is the number's: a new currency of a known number takes that number's `private_to`, and the
switch moves all of them. A dedupe key names the account as `<number>`, or `<number>/EUR` outside
francs.

Writers set `household_id` and copy `private_to`: from the account to its statements and bookings
(a new number takes the file's), from the file to the evidence rows (trades, holdings, fees). A
file records who uploaded it (`files.uploaded_by`: the web upload's user, the ingest token's user,
inherited by ZIP entries; null for files stored before 008). A file may feed a private account only
when its uploader is that account's person, and then it becomes private to them; shared accounts
take any member's file and the file stays shared. Otherwise (another member's upload, or no
recorded uploader) the parse stores nothing, leaves the account untouched and ends in review
with the generic check "this account number is already registered in your household". The overlap
check of a parse sees only the rows its file's viewer may see. A private booking recategorised with
"similar" changes that booking only (no household rule). A payback link counts for a member only
when both its expense and its income are visible to them. The classifier trains and is evaluated on
shared bookings only. Privacy hides contents, not existence, from housemates: uploading bytes that
already exist in the household answers `{ name, duplicate: true }` whether the existing file is
shared or private to someone else, and never names it.

Health insurer statements and salary certificates (parsers of document type `insurance` or
`salary`, `packages/server/src/sharing.ts`) are private to their uploader by default (migration
027). A PDF or photo is held private from the upload until it has been read, since what it holds is
unknown before that; then it is shared, or stays private when a personal parser claims it (in doubt,
also by file name or upload hint). A document nothing could be read of (OCR off, failed, timed
out or over its limits, over the parsers' page limit, an encrypted PDF) stays private, photos
included, until a later reading or the uploader's switch. `files.sharing` records who decided: the uploader's switch
(`PATCH /v1/files/:id/privacy`) is never overridden by a later parse, and files stored before 027
(`sharing` null) keep the visibility they had. A parse follows its file: a restrictive policy shows a
`parses` row only to who can see the `files` row. A statement of an insurer without a parser is not
recognised and is shared like any other document.

Rows of an account take `private_to` from that account on every parse; only evidence rows with no
account (trades, holdings, fees) take it from the file. A parse that is refused for an account
private to somebody else leaves that file's existing statements and bookings there untouched. A
shared booking is labelled from shared data only (shared account numbers, shared payroll).

Known limits (accepted): privacy hides contents, not existence.
- The generic "already registered in your household" check reveals that a private account number exists.
- A payback income can be linked once: if anna links a shared income to her private expense, bea's
  later attempt to link it to a shared expense is accepted but is a silent no-op.
- Any member's private upload can claim an IBAN first.
- Evidence rows are never counted twice for a person: a row another member recorded privately makes
  the same shared row a silent no-op. (A fee with a depot number and one without are both kept.)
  The worker acts for a household,
not a person, so parsing and categorising see private rows of that one household
(`householdOf`); a categorise job's payload is `{ householdId }`, and a job an older backend queued
with `{ owner }` is resolved once through `households.legacy_owner`: since migration 009 that
resolution is the job's own `household_id` column, which the migrations backfill from the payload.

### Row-level security (RFC 0001, stage 3)

The application filters above stay. Postgres enforces the same rule a second time, so a forgotten
filter returns nothing instead of another household's rows.

**Roles** (created by the operator, never by a migration):

| Role | Owns tables | BYPASSRLS | Used by |
|---|---|---|---|
| `finance_owner` | yes | no | the one-shot `migrate` service only: `migrate()` and the category preset (`DATABASE_MIGRATE_URL`). The backend and the worker never hold its login |
| `finance_app` | no | no | backend and worker at run time (`DATABASE_URL`): select, insert, update, delete on the data tables, no DDL, no TRUNCATE |

`compose.yaml` mounts `scripts/postgres-init/10-finance-roles.sh` into the database container; it creates
both roles (passwords from `FINANCE_OWNER_PASSWORD` and `FINANCE_APP_PASSWORD`, passed as secret files)
the first time the volume is initialised, and makes `finance_owner` the owner of the database. The
Postgres superuser (`POSTGRES_USER`) is for administration only.

**Migrating is a separate, one-shot step.** The `migrate` service of `compose.yaml` (`command: ["migrate"]`, `restart: "no"`) runs
`packages/server/src/migrate-cli.ts` with the same image: it applies the migrations under their advisory lock, seeds the category preset
and exits 0. It is the only service that gets the `finance_owner` secret and `DATABASE_MIGRATE_URL`. `backend` and `worker` wait for it
(`depends_on: migrate: condition: service_completed_successfully`), mount no owner secret and read no `DATABASE_MIGRATE_*` variable
(tests read the sources and `compose.yaml` to keep it so). They only check, at start, that `schema_migrations` holds every migration file the
image ships (`finance_app` may read that table, not write it). So code running in the backend has no owner login to reach for: it cannot drop a
policy, turn off `FORCE`, or read what row-level security hides.

**Existing installs** (the volume already holds data, so the init script does not run again): back up, create the two roles,
run `migrate` once with the old superuser, then start the stack. The tested commands, and how to go back, are in
[upgrading.md](upgrading.md). Migration 009 has to take ownership of the tables, which only a superuser (or their owner) may do.

What fails closed at each wrong step (the process exits, nothing is half-applied, no data is exposed):

| Mistake | What you see |
|---|---|
| `DATABASE_URL` is still the old superuser (or any BYPASSRLS role) | backend and worker, before anything else: `refusing to start: database role "finance" is a superuser or has BYPASSRLS, so row-level security would not apply. Connect as finance_app (docs/architecture.md, Row-level security).` |
| The backend or worker starts on a database that was not migrated (migration skipped) | `refusing to start: cannot read schema_migrations (permission denied for table schema_migrations); the database is not migrated for this version. Run the migrate service first (docs/architecture.md, Row-level security).` On a partly migrated database: `refusing to start: the database is not fully migrated (missing 009_households_rls.sql). Run the migrate service first (...)`. Compose never starts them without a completed `migrate`. |
| Roles created after 009 ran (it printed a warning and created no policies), or `DATABASE_URL` names another role | `refusing to start: no row-level security policy applies to the database role "finance_app". Connect as finance_app, and create the roles before migration 009 (docs/architecture.md, Row-level security).` Fix: `delete from schema_migrations where name in ('009_households_rls.sql', '010_household_management.sql', '018_reparse_keeps_user_data.sql', '023_prices.sql', '024_receipts.sql', '025_suggestions.sql', '026_booking_sources.sql', '030_fx_rates.sql', '031_fx_needs.sql', '033_fx_rate_on.sql');` as the superuser and migrate once more with the superuser (all are idempotent; 009 revokes every grant, so the later migrations that grant must run again after it). |
| Migrating as `finance_owner` before the tables were handed over (the default `migrate` service on an old volume) | `[migrate] failed: permission denied for table schema_migrations`, exit code 1; nothing is applied and `docker compose up` stops with `service "migrate" didn't complete successfully`. |
| `DATABASE_MIGRATE_URL` unset in the migrate service | `[migrate] DATABASE_MIGRATE_URL is not set: it names the schema owner (finance_owner), docs/architecture.md, Row-level security`, exit code 1. |
| `docker compose up` on an old volume before the roles exist | `[migrate] failed: password authentication failed for user "finance_owner"`, exit code 1. |
| `finance_app` does not exist or has another password | `role "finance_app" does not exist` or `password authentication failed for user "finance_app"` from the first query. |

**Request bodies are read before the transaction opens.** `inRequest` buffers the whole body (multipart, ZIP, files, JSON) with a size limit
(200 MB for `POST /v1/files`, 1 MB for every other request; over the limit is `413` with no database connection used) and only then opens
`withCtx`; handlers read the buffered body with `c.req.parseBody()` / `c.req.json()`. A client that uploads slowly or stalls mid-body
therefore holds its own socket and nothing in the pool, so a few slow uploads cannot starve the backend. (The 401 check and the identity
resolution come first; resolution is one short statement.)

**Timeouts on `finance_app`** (set per role by the init script and by the upgrade steps): `idle_in_transaction_session_timeout = 60s` ends a
transaction that sits idle, so a hung handler or a lost client cannot hold a pooled connection and its locks for ever; nothing legitimate
idles that long, since bodies are read before a transaction opens and jobs hold none while they work. `statement_timeout = 120s` stops a
runaway query. **These are an operational safety net, not a security boundary**: a role may override its own session defaults
(`alter role finance_app set ...`, or `set statement_timeout` in a session), so anyone who can run SQL as `finance_app` can lift them. They do
not apply to `finance_owner` (migrations).

**Fail closed.** Backend and worker refuse to start (one line, exit 1; see the table above) when the role behind `DATABASE_URL` is a
superuser or has `BYPASSRLS`, when the database is not fully migrated, and when no policy applies to the role. They never migrate. Migrations that
change rows after 009 run as `finance_owner`, which `FORCE` binds as well: they must `alter table ... no force row level security` around those
statements (or set a context).

**Jobs hold no connection while they work.** The worker gives `parseFile`, `parseCsvFile` and `categoriseHousehold` a `Run` (a short
`withCtx` per call): the file row is read in one short transaction, the heavy work (reading the stored file, OCR, parsing, classifier
training; up to minutes) runs outside any transaction, and a second short transaction writes, with the advisory lock and the
reconcile, overlap and foreign-account decisions inside it. HTTP requests are one transaction each.

**Context.** `withCtx` (`packages/core/src/db/context.ts`) opens a transaction and sets
`app.household_id`, `app.user_id` and `app.worker` with one parameterised
`select set_config(..., true)` (never `SET`, never string-built SQL; a test keeps `sql.raw` and `unsafe(` out of the sources),
transaction-local, so a pooled connection never carries a household into the next request. After identity
resolution the backend runs the whole request in `withCtx` and handlers read the transaction
(`txOf(c)` / `dbOf(c)`, type `Scoped`); the route factories take no pool. The transaction rolls back when a
handler throws or answers 5xx. The worker runs each job in `withCtx({ householdId: job.household_id, worker: true })`; the job
queue itself (`jobs`, ids not finances) has no RLS.

**Policies** (migration 009; `app_household()` and `app_user()` read the settings and are null when unset, so an unset context matches no row):

- tables with `private_to` (files, accounts, statements, transactions, trades, holdings, fees, receipts, fx_rates):
  `household_id = app_household() and (private_to is null or private_to = app_user())`;
- rules, budgets, goals, reimbursements, parses, prices and their fetch status: `household_id = app_household()`;
- suggestions (migration 025): the household's, and only where the file and booking they are about are visible;
- `reparse_carry` (migration 018, user input set aside by a re-parse): the worker policy only, no member reads it. A member
  who labels or pairs a booking drops what is held for it through `forget_held`, which runs as `finance_owner` (own policy);
- settings and ingest tokens: the household half and `user_id is null or user_id = app_user()` (a personal value or token is its owner's);
- categories: select the preset (household null) or the own household's, only inside a context; insert, update and delete only
  the own household's. The preset is read-only to the app (a `finance_owner` policy lets the owner seed it);
- the worker's second permissive policy on every table above except categories: `household_id = app_household() and app_user() is null and current_setting('app.worker', true) = 'on'`.
  The household condition is part of it: permissive policies are OR-ed, and without it the worker would see every household;
- `users`, `households`, `memberships`: select only, a user sees themself, their memberships and the households those name;
  nothing is writable by the app. `finance_owner` has a policy on them (and select on ingest tokens) for the functions below.

**Before a context exists** (sign-in, ingest token) two `security definer` functions owned by `finance_owner`
(`set search_path = pg_catalog, public, pg_temp`, every table schema-qualified, `execute` only for `finance_app`)
do the work: `resolve_identity(...)` is the claim-once, race-safe resolution of `identity.ts`, `find_ingest_token(hash)`
returns one live token's id, user and household. The tables themselves are unreadable to `finance_app` without a context.

**Threats considered and what answers them**

- *Permissive policies OR together*: the worker policy repeats the household condition; a test reads as every context with the filter removed.
- *`security definer` hijack*: pinned `search_path` with `pg_temp` last, schema-qualified names, no `public` execute, a test pins the list of definer functions.
- *The table owner bypasses RLS*: `FORCE` on every table; the owner reads and writes nothing without a policy.
- *Connection reuse*: transaction-local settings only; a test alternates contexts on a pool of one connection.
- *The worker flag*: it widens only a context with no user and still names one household; a request never sets it.
- *Default privileges and sequences*: none are set, so a new table is closed to `finance_app` until a migration grants it and a policy covers it; a coverage test fails for any table with a household that lacks forced RLS and a policy, and for any table `finance_app` can write that is neither under RLS nor `jobs`.
- *Views and functions that read past policies*: the one view, `receipt_parts`, reads as its caller (`security_invoker`); the `security definer` functions are those of sign-in (above), household management (stage 4), the inference opt-ins (020), file deletion and the scrub (013, 024), the re-parse and scan hand-overs (018, 022) and `price_households_due` (RFC 0007).
- *COPY and TRUNCATE*: `finance_app` has neither TRUNCATE nor REFERENCES nor TRIGGER; COPY follows insert and the policies.
- *The users table*: unreadable beyond oneself; sign-in goes through the definer function.
- *Error messages*: a denied write reports `new row violates row-level security policy` with the table name and no data; handlers answer their existing errors.
- *The application holding the owner login*: it does not; only the one-shot `migrate` service does, and tests keep the backend, the worker and their compose services free of it.
- *Temporary tables, objects in the schema, large objects, role attributes*: revoked or not grantable to `finance_app` (init script and tests); it can still change its own session defaults, which is why the timeouts are a safety net.

### Household management (RFC 0001, stage 4)

`finance_app` cannot read other users or write memberships, so the management endpoints (`routes/household.ts`) call five `security definer`
functions of migration 010 (migration 020 adds `set_household_llm` and `set_member_llm` for the inference opt-ins, and `llm_file_allowed`, which answers the worker yes or no for one file of one household): `list_household_members`, `add_household_member`, `remove_household_member`, `set_household_member_role` and
`files_private_to_only`. Like the stage 3 functions they are owned by `finance_owner`, pin `search_path`, qualify every name, and are executable by
`finance_app` only. None takes a household: it is `app_household()`, and the caller is `app_user()`; a context whose user is not a member of its
household is refused. The admin check, the last-admin rule and the empty-household rule live inside the functions (a mutation test removes the
admin check from a throwaway copy and shows the suite fail). Concurrent membership changes are serialised by one advisory lock, so two admins
removing or demoting each other cannot leave a household without an admin. `finance_owner` gets read-only policies on the tables the functions
inspect and one narrow update policy on `ingest_tokens.revoked_at`; they apply to nobody who connects as `finance_app`.

Errors are `{ error, code }` with stable codes (`invalid`, `not_admin`, `not_found`, `unknown_user`, `already_member`, `other_household`,
`last_admin`, `no_change`, `ambiguous_user`: 409, two users have the same username) and never carry an id, a username or a household of anybody else.

- **One household per person, roles admin and member.** A household keeps at least one admin; the last one can be neither removed nor demoted.
- **Adding** is by the exact username (trimmed, NFC, case-sensitive, at most 200 characters; longer is 400 `invalid`) of a user who has signed in (migrated, unclaimed users count). A user who
  belongs to another household is moved only if that household is empty (no files, accounts, rules, budgets, goals, settings, own categories,
  tokens or jobs) and they are its only member: that household is then deleted. Otherwise the answer is 409 `other_household` and nothing changes.
  Accepted: an admin can probe whether a username exists (404 `unknown_user` against 409 or 201). Usernames are display names from the identity
  provider, not secrets, and inviting by email or code needs infrastructure this self-hosted app does not have.
- **Removing or leaving.** The person's ingest tokens for that household are revoked (and stay revoked if they are added again). Their private
  rows stay in the household with `private_to` unchanged: nobody else can read them, an admin included, and nothing is deleted; they are the
  person's again if they are re-added. With no membership left, the person's next request creates a household named after them with them as
  admin, exactly like a first sign-in (`finance_ensure_household`; one household even for concurrent requests).
- **Private accounts.** Only an admin makes a shared account private (to themself); only its owner makes it shared. In one transaction the
  account, its statements and bookings, and the files that feed it change together. A file becomes private only if every account it feeds is
  private to that same person; `files_private_to_only` decides that, because a member cannot see other members' private accounts (a camt file
  feeding two accounts, one private to each of two admins, stays shared). Making an account shared sends a private file back to shared only when no account it feeds is still private to anyone; while any stays private, the file and its account-less rows stay private. Trades, holdings and fees have no account: they follow their file. Rows and files of other
  accounts are never touched. Private accounts hide data from other members, not from the database operator.

### Threat model (row-level security)

The wall protects against **a missing or wrong filter in application code**: a query that forgets `household_id` or `private_to`, a join that
reaches the other household's rows, a new route written without `visible()`. In those cases Postgres answers with nothing, and the tests prove it
for every table with the application filters removed.

It does **not** protect against someone who can run **arbitrary SQL as `finance_app`** (a SQL injection, or code execution in the backend or the
worker). They can set the context settings themselves (`app.household_id`, `app.user_id`, `app.worker`) and so read any household; call
`resolve_identity` with any username; retarget rows in `jobs`, which has no RLS by design (it holds ids, not finances); and set `private_to` to
themselves on shared rows they can already see. Nothing here changes that, and nothing claims to. What limits the damage is that `finance_app` cannot
change the schema, policies or roles, cannot read the migration login (it is not in the backend at all), and that the application builds no SQL
from request data (a test keeps `sql.raw` and `unsafe(` out of the sources).

`finance_owner`, the Postgres superuser and anyone with access to the database host or its backups see everything, private accounts included. Private
means hidden from other members of the household, not from administrators.
