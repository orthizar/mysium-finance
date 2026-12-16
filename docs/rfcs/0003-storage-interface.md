# RFC 0003: Storage interface for original documents

- Status: Draft
- Milestone: 0.3 Foundations
- Depends on: 0001 (`household_id` in keys).

## Summary

Put the originals behind a small `BlobStore` interface with two drivers: local disk (today's
behaviour) and S3-compatible object storage. Blobs stay content-addressed by SHA-256, now
under a household prefix. Encryption at rest is delegated to the disk or bucket in 0.3; the
interface leaves room for application-level encryption later.

## Motivation

- `packages/server/src/store.ts` writes `<FILES_DIR>/<ab>/<sha256>` and `backend.ts` serves
  `Bun.file(pathOf(sha))` directly. Backend and worker must share a volume, which rules out
  running them on different hosts and any hosted deployment.
- Keys are global, not per owner: two households that upload the same PDF share one blob, so
  deleting one household's data cannot delete its originals safely. There is no deletion today.
- Contributors running on a NAS or cloud want MinIO, Garage, R2 or S3.

## Design

### Interface

```ts
// packages/core/src/storage/index.ts
export interface BlobRef { householdId: string; sha256: string }
export interface BlobStore {
  /** Hashes, writes if absent, returns the hash. Idempotent; concurrent puts of one key are safe. */
  put(householdId: string, bytes: Uint8Array): Promise<{ sha256: string; size: number }>;
  get(ref: BlobRef): Promise<Uint8Array>;
  stream(ref: BlobRef): Promise<ReadableStream<Uint8Array>>;
  has(ref: BlobRef): Promise<boolean>;
  delete(ref: BlobRef): Promise<void>;
  /** For the scrubber and migration: every key under a household, or all. */
  list(householdId?: string): AsyncIterable<BlobRef>;
}
export function storeFromEnv(env = process.env): BlobStore;
```

Callers never build paths. `ingest.ts` calls `put`, `parse-job.ts` calls `get`, and
`/v1/files/:id/raw` calls `stream` (with the existing immutable cache header, since a key's
content never changes).

### Keys

`h/<household_id>/<sha256[0:2]>/<sha256>`. The prefix scopes listing, export and deletion to
one household; the two-character fan-out keeps directories small on local disk. Dedupe stays
per household (the `files (household_id, sha256)` key from 0001), matching today's per-owner
dedupe. Cross-household dedupe is rejected: it saves little and turns delete into reference
counting across tenants.

### Drivers

| Driver | Config | Notes |
|---|---|---|
| `local` (default) | `FINANCE_STORAGE=local`, `FINANCE_FILES_DIR` | write to `<key>.tmp-<rand>`, fsync, rename: atomic, no partial blobs |
| `s3` | `FINANCE_STORAGE=s3`, `FINANCE_S3_ENDPOINT`, `_BUCKET`, `_REGION`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY` or `_FILE` variants, `FINANCE_S3_PREFIX` | Bun's built-in S3 client, no new dependency; path-style for MinIO/Garage |

Secrets accept `*_FILE` variants, like `DATABASE_PASSWORD_FILE` today. After `put` on S3 the driver
checks the stored object's size. Reads are verified by a
background `scrub` job (weekly, `cpu` queue) that re-hashes a sample and reports mismatches in
`/v1/status`; reads on the hot path are not re-hashed.

### Deletion

New in 0.3: deleting a file row (UI action, or household deletion) removes its bookings
(already `on delete cascade`) and then the blob, in that order: the row is deleted in a
transaction, the blob after commit. A crash in between leaves an orphan, never a dangling row;
the scrubber deletes blobs with no `files` row older than a day.

### Encryption at rest

0.3 stance: the operator's layer. Local: an encrypted volume (LUKS, FileVault, ZFS native
encryption). S3: server-side encryption on the bucket (SSE-S3 or SSE-KMS); the driver sets no
encryption headers itself, so any provider's default policy applies. The docs say this plainly.

Application-level envelope encryption (a data key per household, wrapped by a key from
`FINANCE_MASTER_KEY_FILE`) is deferred: it protects against a stolen bucket, not against a
stolen database host that also holds the key, and makes key loss fatal for every original. The
interface allows it later as a wrapping driver (`encrypted(inner, keyring)`) plus a
`files.enc` column; no change to callers.

## Migration/rollout

No schema change beyond 0001. A one-off `storage-migrate` job, queued on first start after
upgrade:

1. For every `files` row, copy `<FILES_DIR>/<ab>/<sha>` to `h/<household>/<ab>/<sha>` through
   the configured driver (local → local is a hard link where possible, so no extra disk).
2. Verify the SHA-256 of the copy.
3. Record progress in `settings` (`storage_migrated_until`), so it resumes after a restart.
4. Old paths are deleted only by an explicit `bun run storage:cleanup` the operator runs after
   checking the app; the release notes say so.

Moving from `local` to `s3` later uses the same job with source and target drivers
(`bun run storage:copy --from local --to s3`).

## Alternatives rejected

- **Blobs in Postgres (`bytea` / large objects).** Simple backups, but bloats the database,
  slows vacuum and dumps; PDFs and photos are write-once and belong in object storage.
- **Global content addressing.** Covered above.
- **A generic storage library (e.g. an abstract FS package).** Two drivers are ~150 lines;
  a dependency adds supply-chain surface for no gain.
- **Pre-signed URLs to the browser.** Would expose the storage host and bypass the web proxy
  rule that the browser only talks to the web app.

## Security & privacy

Keys contain a household id and a hash, never a filename or a name. The original filename stays
in `files.name` (it can contain personal data, e.g. statement numbers). S3 credentials are
scoped to one bucket and prefix. Blob access always goes through a `files` row read under RLS
(0001), so a guessed hash is not enough.

## Decisions

Accepted by the maintainer; each is reflected in the Design above.

- **Dedupe is per household**, not global. Cross-household dedupe would leak that another
  household holds the same file (an upload that reports "already stored" confirms it).
- **No opt-in file encryption in 0.3.** Disk or bucket encryption covers it (see Encryption at
  rest); the wrapping-driver option stays open and is revisited later.

## Open questions

1. Hard-link migration on local disk, or a plain copy for simplicity?
