# RFC 0004: One ingest path for every document

- Status: Accepted (2026-12-17)
- Milestone: 0.3 Foundations
- Depends on: 0001 (household context), 0003 (storage), 0005 (`detect` on parsers). Migration numbers are provisional.

## Summary

One ingest service behind two doors: the web upload (`POST /v1/documents`, session) and the
share-sheet endpoint (`POST /api/ingest`, device token). Any document goes in: bank
statements, receipt photos, tax statements, insurance letters, salary certificates, ZIP
exports. Files are sniffed by content, deduplicated by SHA-256 per household, stored, and a
`parse` job routes each to the parser whose `detect` claims it. Anything no parser claims is
kept and shown in the review inbox, either for the user to classify or, from 0.7, for an
inference step. Nothing is ever rejected silently.

## Motivation

- Two code paths exist today with their own accept lists and limits (`ingest.ts` and
  `routes/tokens.ts`: 200 MB vs 50 MB, duplicated `ACCEPT` regexes).
- Routing is PostFinance's filename prefix (`kindFromName`: `REP_`, `KK_Abrechnung`, …). A
  renamed file, another bank or a shared photo becomes `unknown` or `receipt`.
- Image uploads are stored but `parse-job.ts` returns early for non-PDFs: no parse row, no
  review entry, nothing visible to the user.
- The iOS Shortcut should be one "Share to Mysium" action for every document and photo.

## Design

### Service

```ts
// packages/server/src/ingest.ts
export type Source = "web" | "share" | "zip";
export interface IngestInput { name: string; bytes: Uint8Array; source: Source; hint?: DocTypeHint }
export interface Ingested { name: string; id?: string; duplicateOf?: string; skipped?: SkipReason }
export type SkipReason = "unsupported-type" | "too-large" | "zip-limit" | "empty" | "encrypted";
export function ingest(tx: Tx, ctx: Ctx, input: IngestInput, store: BlobStore): Promise<Ingested[]>;
```

Both routes parse multipart, apply limits, and call `ingest` inside `withCtx` (0001). The
response shape stays `summarise()`'s, so the existing Shortcut keeps working. `hint` is an
optional form field (`statement`, `receipt`, `tax`, `insurance`, `salary`, `other`) the
Shortcut can ask for; it is a tie-breaker for detection, never a bypass of checks.

### Accepted content (sniffed by magic bytes, not extension)

| Type | Magic | Notes |
|---|---|---|
| PDF | `%PDF-` | encrypted PDFs are stored and flagged `encrypted` for review |
| JPEG, PNG, WebP, HEIC/HEIF | standard signatures, `ftyp heic/heix/mif1` | stored as uploaded, no transcoding |
| ZIP | `PK\x03\x04` | expanded one level; nested ZIPs skipped |
| XML, CSV | `<?xml` / text heuristics | stored in 0.3 with `state = held` and a reason in the review inbox; parsers arrive in 0.4 (camt.053, CSV mappings) |

Everything else: `skipped: "unsupported-type"`. `files.mime` is set from the sniffed type.

### Limits

| Limit | Value | Where |
|---|---|---|
| file | 50 MB | both doors |
| request | 200 MB web, 50 MB share | before parsing the body (`content-length`) and after |
| ZIP entries | 1 000, skipping `__MACOSX/` and dotfiles | from the central directory, before inflating |
| ZIP expanded total | 500 MB, ratio per entry ≤ 100:1 | fflate `filter` sees each entry's `originalSize` first |
| share rate | 60 uploads / 10 min per token (today's limiter) | in memory; 0.3 keeps it |
| PDF pages parsed | 200 | in the parse job; more → review with reason |

### Schema (`007_documents.sql`)

```sql
alter table files add column uploaded_by uuid references users(id);
alter table files add column source text not null default 'web' check (source in ('web','share','zip'));
alter table files add column hint text;
alter table files add column doc_type text;          -- detected: 'postfinance.rep', … or null
alter table files add column detection jsonb;         -- [{ parser, confidence, reason }]
alter table files add column state text not null default 'queued'
  check (state in ('queued','parsed','review','unrecognised','held','archived'));
```

`files.kind` (the filename-derived type) is kept for one release, then dropped. `held` means
"waiting for a capability" (a parser in 0.4, inference in 0.7); `archived` means the user kept it as a document
without bookings (an insurance policy, a contract).

### Detection and routing (in the `parse` job)

1. Load the blob, extract `PdfText` for PDFs (`extractWords`), nothing for images in 0.3.
2. Call `detect` on every registered parser (0005) with the name, mime, hint and words. Each
   returns `null` or `{ confidence: 0..1, reason }`; a filename convention is one signal among
   others, so `REP_*.pdf` still routes as today.
3. Highest confidence ≥ 0.8 with no other parser within 0.1 (global defaults; a parser may declare
   its own later, when a real case needs it) wins → `parse` → checks →
   `state = parsed` (reconciled) or `review` (not reconciled, no bookings, as today).
4. No winner → `state = unrecognised`; ambiguity → `review` with both candidates listed.
5. Images and unrecognised documents get a `parses` row with status `review` and a reason, so
   they appear in the inbox. If an inference adapter is configured (0.7), the job instead
   enqueues `extract` with `requires = 'llm'` and sets `state = held`.

### Review inbox actions

"This is a …" (pick a parser; re-runs detection with that parser forced, still gated by its
checks), "Keep as document" (`archived`), "Delete" (0003 deletion). A user choice is stored in
`detection` with `reason: 'user'` so a reparse after a parser upgrade respects it.

### Dedupe

`files (household_id, sha256)` unique, as today per owner. A duplicate returns `duplicateOf`
with the existing id, so the Shortcut can say "already uploaded". The same statement
downloaded twice with different bytes is caught later by booking `dedupe_key`s, and evidence
documents never create bookings (AGENTS.md rule), so re-uploads cannot double count.

### iOS share sheet

The upload token is bound to one household at creation, and the endpoint always uses that
household; there is no household parameter. One Shortcut, "Share to Mysium", accepting PDFs, images and files from the share sheet and a
"Take photo" action for receipts. It posts every item to `POST /api/ingest` with the device
token and an optional `hint` from a menu. No other endpoint is exposed.

## Alternatives rejected

- **One endpoint per document type.** Pushes classification onto the user and the Shortcut.
- **Trust the extension or client MIME type.** Wrong for shared files and spoofable.
- **Reject unrecognised documents.** Loses the user's file and the signal that a parser is
  missing; holding them costs only storage.
- **Transcode HEIC to JPEG on upload.** Adds a native dependency; inference adapters and
  browsers that need JPEG can convert at read time.

## Security & privacy

The share endpoint stays the only route meant for exposure: token-authenticated, rate- and
size-limited, ZIP-bomb guarded. Parsing runs in the worker, not in the request. Filenames are
stored but never used as storage keys. Detection never calls a model unless one is configured.

## Migration/rollout

`007_documents.sql` backfills `state` from the current `parses` row (`ok` → `parsed`, `review`
→ `review`, images → `unrecognised`) and `doc_type` from `kind`. Queue a reparse for image
files so they show up in the inbox. Old Shortcut versions keep working unchanged.

## Decisions

Accepted by the maintainer; each is reflected in the Design above.

- **XML and CSV are accepted before 0.4**: stored, `state = held`, listed in the review inbox
  with the reason "no parser yet", and routed once a 0.4 parser claims them.
- **Confidence threshold 0.8 and margin 0.1 are fixed global defaults.** A parser may declare
  its own later when a real case needs it.
- **The share endpoint always uses the upload token's household** (tokens are bound to one
  household at creation); there is no household parameter.
