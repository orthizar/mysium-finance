# Architecture

## Flow of a document

1. **Upload**: through the web app (files, a ZIP, or the camera) or `POST /api/ingest` from
   the iOS Shortcut. ZIPs are expanded. Each file is stored under `<ab>/<sha256>` (see
   [Storing originals](#storing-originals)) and deduplicated per user by hash, so uploading a whole export again is safe.
2. **`parse` job**: the worker picks the parser from the bank's filename convention and
   extracts words *with coordinates*. Bank PDFs often have an unusable text stream (one glyph
   per line, reversed order, glyphs drawn twice for bold), so every parser works from
   positions.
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
confirmations, fund trade confirmations, interest closings) are kept as **evidence** and
never create bookings. Counting them would count the money twice. Fund data goes to `trades`
and `holdings`.

## Storing originals

The original documents sit behind the `BlobStore` interface (`packages/core/src/storage`,
[RFC 0003](rfcs/0003-storage-interface.md)). Blobs are content-addressed by SHA-256 under the key
`<ab>/<sha256>`; a blob is reachable only through a `files` row, read under row-level security.

| `FINANCE_STORAGE` | Where | Settings |
|---|---|---|
| `local` (default) | files under `FINANCE_FILES_DIR` (`/data/files`), written to a temporary name, flushed and renamed | backend and worker must share the directory |
| `s3` | objects in an S3-compatible bucket, path-style | `FINANCE_S3_ENDPOINT`, `_BUCKET`, `_ACCESS_KEY_ID` and `_SECRET_ACCESS_KEY` (or their `_FILE` variants); optional `_REGION` (`us-east-1`) and `_PREFIX` |

The backend and the worker refuse to start on a missing or ambiguous setting. They do not contact
the bucket at startup, so a wrong key or bucket name shows on the first upload or read.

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

## Scans and photos (OCR)

Photos (JPEG, PNG, HEIC, WebP) and image-only PDFs go through an optional OCR step in the
`parse` job (`packages/core/src/ocr.ts`). It runs only when a PDF has no text layer, never for
a PDF that has one.

- **Same output as the PDF extractor.** The engine returns words with boxes; they are scaled
  to PDF points (300 dpi assumed for photos) into the same `PdfText`, so parsers are untouched.
  Words below Tesseract confidence 30 are dropped, which makes totals fail rather than guess.
- **Never booked automatically.** A parsed OCR document is stored in *Needs review* with its
  checks, but creates no accounts, statements, bookings, trades or holdings, even when it
  reconciles. A scan is often a copy of a PDF statement already imported, and one misread
  character in a booking text changes its dedupe key, so the money would be counted twice.
  Documents with no parser (receipts, unknown scans) stay in review with the note "read by OCR".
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

## Model inference

Optional and off by default (RFC 0006). `packages/core/src/inference` holds one contract
(`complete`, `vision`, `available`) and three adapters over `fetch`: `openai` (and compatible servers), `anthropic` and `ollama`.
Receipt photos (below) call one; the fallback for unknown layouts (#24) will.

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

## Money

All amounts are integer Rappen (`bigint`). Floats never touch money.

## Schema

`packages/core/src/db/schema.ts` declares every table in Drizzle (v1) and mirrors migrations
001-009 exactly, including constraint names, defaults, checks and indexes (the policies of 009 are not declared there). Money columns are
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
scoping and private accounts, migration 008 on seeded databases, and row-level security (`rls.int.test.ts`). Each suite creates its own database on the server `DATABASE_URL` points to and drops it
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
- `POST /api/ingest` is the only backend route meant for exposure. It takes per-device
  tokens, which are stored hashed, revocable, rate-limited and size-limited.
- Sign-in is OpenID Connect with an explicit allow-list (`FINANCE_ALLOWED_USERS`): entries are
  usernames or `sub:<subject>`. A profile without `sub` or username is refused. The session
  holds `iss`, `sub`, username and display name; `preferred_username` (or
  `OIDC_USERNAME_CLAIM`) is display-only and never a key. On the first sign-in after the
  upgrade, a user whose username matches an unclaimed pre-existing row claims it once, only
  when the token's issuer equals `OIDC_ISSUER`.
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

Writers set `household_id` and copy `private_to`: from the account to its statements and bookings
(a new account takes the file's), from the file to the evidence rows (trades, holdings, fees). A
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

Rows of an account take `private_to` from that account on every parse; only evidence rows with no
account (trades, holdings, fees) take it from the file. A parse that is refused for an account
private to somebody else leaves that file's existing statements and bookings there untouched. A
shared booking is labelled from shared data only (shared account numbers, shared payroll).

Known limits (accepted): privacy hides contents, not existence.
- The generic "already registered in your household" check reveals that a private account number exists.
- A payback income can be linked once: if anna links a shared income to her private expense, bea's
  later attempt to link it to a shared expense is accepted but is a silent no-op.
- Any member's private upload can claim an IBAN first.
- Evidence rows share household-wide unique keys: an identical trade, fee or holding recorded
  privately by one member makes another member's identical shared row a silent no-op. The worker acts for a household,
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

**Existing installs** (the volume already holds data, so the init script does not run again). Do these in order:

1. **Back up.** `pg_dump` the database (and the `files` volume) and keep it until the new version has run.
2. **Stop the backend and the worker** (`docker compose stop backend worker`). Leave `db` running.
3. **Create the two roles** as the Postgres superuser of your volume (`POSTGRES_USER`), with two different
   generated passwords, and hand the database over. Passwords come from your shell or a file, never from the repo:
   ```bash
   FINANCE_OWNER_PASSWORD=$(openssl rand -hex 24); FINANCE_APP_PASSWORD=$(openssl rand -hex 24)   # put both in .env
   docker compose exec -T db psql -U finance -d finance -v ON_ERROR_STOP=1 \
     -v owner_pw="$FINANCE_OWNER_PASSWORD" -v app_pw="$FINANCE_APP_PASSWORD" <<'SQL'
   create role finance_owner login nosuperuser nobypassrls nocreatedb nocreaterole password :'owner_pw';
   create role finance_app   login nosuperuser nobypassrls nocreatedb nocreaterole password :'app_pw';
   alter database finance owner to finance_owner;                 -- your database name
   revoke temporary on database finance from public;               -- no temporary tables for the application
   revoke create on schema public from public;
   revoke execute on function lo_creat(integer), lo_create(oid), lo_import(text), lo_import(text, oid) from public;
   alter role finance_app set idle_in_transaction_session_timeout = '60s';
   alter role finance_app set statement_timeout = '120s';
   SQL
   ```
   (The same statements the init script runs; with `psql -v` the passwords are visible in the process list for
   a moment, so run this on the host you trust, or use `\set owner_pw \`cat /path/to/file\`` as the init script does. The
   revokes are done here and not in migration 009: 009 runs as `finance_owner`, which cannot revoke on a schema or a catalog function it does not own.)
4. **Run the `migrate` service once, with the OLD superuser.** Migration 009 has to take ownership of the tables, which only a
   superuser (or their owner) may do. Pull the new `compose.yaml` and images, then, with your Postgres superuser password
   (percent-encode special characters in it; nothing is written to `.env`):
   ```bash
   docker compose pull
   read -rs -p 'Postgres superuser password: ' PGPW; echo
   docker compose run --rm -e DATABASE_MIGRATE_URL="postgres://finance:${PGPW}@db:5432/finance" migrate
   unset PGPW
   ```
   (A password in the URL wins over the secret file.) 009 transfers every table to `finance_owner`, enables and forces RLS, creates the
   policies and grants `finance_app`; the command prints `[migrate] done` and exits 0. From now on the superuser is not used by the
   application at all, and every later start of the stack runs `migrate` as `finance_owner` by itself.
5. **Start the stack:** `docker compose up -d`. `DATABASE_URL` is `finance_app` for the backend and the worker (the compose default, password from
   the `finance_app_password` secret); `migrate` runs first, the backend and worker start when it has completed.

What fails closed at each wrong step (the process exits, nothing is half-applied, no data is exposed):

| Mistake | What you see |
|---|---|
| `DATABASE_URL` is still the old superuser (or any BYPASSRLS role) | backend and worker, before anything else: `refusing to start: database role "finance" is a superuser or has BYPASSRLS, so row-level security would not apply. Connect as finance_app (docs/architecture.md, Row-level security).` |
| The backend or worker starts on a database that was not migrated (step 4 skipped) | `refusing to start: cannot read schema_migrations (permission denied for table schema_migrations); the database is not migrated for this version. Run the migrate service first (docs/architecture.md, Row-level security).` On a partly migrated database: `refusing to start: the database is not fully migrated (missing 009_households_rls.sql). Run the migrate service first (...)`. Compose never starts them without a completed `migrate`. |
| Roles created after 009 ran (it printed a warning and created no policies), or `DATABASE_URL` names another role | `refusing to start: no row-level security policy applies to the database role "finance_app". Connect as finance_app, and create the roles before migration 009 (docs/architecture.md, Row-level security).` Fix: `delete from schema_migrations where name in ('009_households_rls.sql', '018_reparse_keeps_user_data.sql', '024_receipts.sql');` as the superuser and redo step 4 (both are idempotent; 009 revokes every grant, so 018 and 024 must run again after it). |
| Step 4 as `finance_owner` before the tables were handed over (the default `migrate` service on an old volume) | `[migrate] failed: permission denied for table jobs` (the first table statement of 009; `permission denied for schema public` if step 3's `alter database` was skipped), exit code 1; 009 rolls back completely and `docker compose up` stops with `service "migrate" didn't complete successfully`. |
| `DATABASE_MIGRATE_URL` unset in the migrate service | `[migrate] DATABASE_MIGRATE_URL is not set: it names the schema owner (finance_owner), docs/architecture.md, Row-level security`, exit code 1. |
| `finance_app` does not exist or has another password | `role "finance_app" does not exist` or `password authentication failed for user "finance_app"` from the first query. |

**Request bodies are read before the transaction opens.** `inRequest` buffers the whole body (multipart, ZIP, files, JSON) with a size limit
(200 MB for `POST /v1/files`, 1 MB for every other request; over the limit is `413` with no database connection used) and only then opens
`withCtx`; handlers read the buffered body with `c.req.parseBody()` / `c.req.json()`. A client that uploads slowly or stalls mid-body
therefore holds its own socket and nothing in the pool, so a few slow uploads cannot starve the backend. (The 401 check and the identity
resolution come first; resolution is one short statement.)

**Timeouts on `finance_app`** (set per role by the init script and by step 3): `idle_in_transaction_session_timeout = 60s` ends a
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

- tables with `private_to` (files, accounts, statements, transactions, trades, holdings, fees, receipts):
  `household_id = app_household() and (private_to is null or private_to = app_user())`;
- rules, budgets, goals, reimbursements, parses: `household_id = app_household()`;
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
- *Views and functions that read past policies*: there are no views; the only `security definer` functions are the two above and the household management functions (stage 4).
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
