# RFC 0003: Storage interface for original documents

- Status: Accepted (2026-12-17)
- Milestone: 0.3 Foundations
- Depends on: 0001 (`files` rows under RLS).

## Summary

Put the originals behind a small `BlobStore` interface with two drivers: local disk (today's
behaviour) and S3-compatible object storage. Blobs stay global and content-addressed by
SHA-256, with today's key layout `<ab>/<sha256>`; no migration. Encryption at rest is delegated to the disk or bucket in 0.3; the
interface leaves room for application-level encryption later.

## Motivation

- `packages/server/src/store.ts` writes `<FILES_DIR>/<ab>/<sha256>` and `backend.ts` serves
  `Bun.file(pathOf(sha))` directly. Backend and worker must share a volume, which rules out
  running them on different hosts and any hosted deployment.
- There is no deletion today. 0.3 adds deleting a file (below); deleting a whole household's
  originals by reference counting is out of scope for 0.3 (see Deferred).
- Contributors running on a NAS or cloud want MinIO, Garage, R2 or S3.

## Design

### Interface

```ts
// packages/core/src/storage/index.ts
export interface BlobRef { sha256: string }
export interface BlobStore {
  /** Hashes, writes if absent, returns the hash. Idempotent; concurrent puts of one key are safe. */
  put(bytes: Uint8Array): Promise<{ sha256: string; size: number }>;
  get(ref: BlobRef): Promise<Uint8Array>;
  stream(ref: BlobRef): Promise<ReadableStream<Uint8Array>>;
  has(ref: BlobRef): Promise<boolean>;
  delete(ref: BlobRef): Promise<void>;
  /** For startup: the directory is writable, or the bucket can be listed. */
  check(): Promise<void>;
  /** For the scrubber: every blob. */
  list(): AsyncIterable<BlobRef>;
}
export function storeFromEnv(env = process.env): BlobStore;
```

Callers never build paths. `ingest.ts` calls `put`, `parse-job.ts` calls `get`, and
`/v1/files/:id/raw` calls `stream` (with the existing immutable cache header, since a key's
content never changes).

### Keys

`<sha256[0:2]>/<sha256>`, as in `packages/server/src/store.ts` today; the two-character fan-out
keeps directories small on local disk. Blobs are global and content-addressed: the same bytes
are one blob. A blob is reachable only through `files` rows, which are per household and under
RLS (0001). The "already uploaded" check (`files (household_id, sha256)`) reads the household's
own rows, so it never reveals that another household holds the same file. The interface hides the
layout, so callers never depend on it.

### Drivers

| Driver | Config | Notes |
|---|---|---|
| `local` (default) | `FINANCE_STORAGE=local`, `FINANCE_FILES_DIR` | write to `<key>.tmp-<rand>`, fsync, rename: atomic, no partial blobs |
| `s3` | `FINANCE_STORAGE=s3`, `FINANCE_S3_ENDPOINT`, `_BUCKET`, `_REGION`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY` or `_FILE` variants, `FINANCE_S3_PREFIX` (optional, one deployment-wide prefix in the bucket) | Bun's built-in S3 client, no new dependency; path-style for MinIO/Garage |

Secrets accept `*_FILE` variants, like `DATABASE_PASSWORD_FILE` today. After `put` on S3 the driver
checks the stored object's size. Reads are verified by a
background `scrub` job (weekly, `cpu` queue) that re-hashes a sample and reports mismatches in
`/v1/status`; reads on the hot path are not re-hashed.

### Deletion

New in 0.3: deleting a file row (UI action) removes its bookings
(already `on delete cascade`) and then the row, in a transaction. The blob is deleted after
commit only if no `files` row of any household still references that hash (checked as a system
role, since RLS hides other households' rows). A crash in between leaves an orphan, never a
dangling row; the scrubber reports blobs with no `files` row older than a day. It does not delete them
(amended during implementation): a shared bucket or a restored database would make live originals look
like orphans. A bucket and prefix, or a directory, belongs to exactly one instance. Deleting a
whole household's originals is not part of 0.3.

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

No schema change beyond 0001 and no data migration: the key layout stays `<ab>/<sha256>`, so
existing files are already in place. Moving from `local` to `s3` later is a copy of the same
keys (`bun run storage:copy --from local --to s3`).

## Alternatives rejected

- **Blobs in Postgres (`bytea` / large objects).** Simple backups, but bloats the database,
  slows vacuum and dumps; PDFs and photos are write-once and belong in object storage.
- **Household-prefixed keys (`h/<household_id>/...`) with a migration job.** Needs a one-off
  copy of every original (hard links or copies) for a benefit only a hosted service would use.
- **A generic storage library (e.g. an abstract FS package).** Two drivers are ~150 lines;
  a dependency adds supply-chain surface for no gain.
- **Pre-signed URLs to the browser.** Would expose the storage host and bypass the web proxy
  rule that the browser only talks to the web app.

## Security & privacy

Keys contain only a hash, never a filename or a name. The original filename stays
in `files.name` (it can contain personal data, e.g. statement numbers). S3 credentials are
scoped to one bucket. Blob access always goes through a `files` row read under RLS
(0001), so a guessed hash is not enough, and the upload-time duplicate check never crosses households.

## Decisions

Accepted by the maintainer; each is reflected in the Design above.

- **Blobs are global and content-addressed; files are per household.** The household prefix and
  the migration to it are dropped. The "already uploaded" check runs on the household's own
  `files` rows, so it leaks nothing across households.
- **No opt-in file encryption in 0.3.** Disk or bucket encryption covers it (see Encryption at
  rest); the wrapping-driver option stays open and is revisited later.

## Deferred

Per-household key prefixes, per-household encryption and deletion by reference counting are
revisited if a hosted service returns to the roadmap. The `BlobStore` interface hides the
layout, so that change stays local to the drivers.
