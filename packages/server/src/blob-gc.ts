import { sha256Of, type BlobStore, type Runner, type Sql } from "@finance/core";
import { blobs } from "./store";

/**
 * Removing originals without racing uploads (RFC 0003, Deletion). Blobs are shared by every household
 * that uploaded the same bytes, and an upload stores the blob before its `files` row commits. So both
 * sides take a Postgres advisory lock on the hash: uploads share it until they commit, a deleter needs
 * it alone and looks for references only once it holds it.
 */
const lockKey = (sha256: string) => `blob|${sha256}`;

/**
 * Write an upload's bytes ahead of its transaction, so that a slow store holds no database connection.
 * No lock and no guarantee: a deleter may remove the blob again, and `putBlob` is still what makes sure
 * it is there when the `files` row commits (then it usually only has to look).
 */
export async function prestoreBlob(bytes: Uint8Array) {
  await blobs().put(bytes);
}

/** Store an upload's bytes. `sql` must be the transaction that inserts the `files` row. Every upload goes through here. */
export async function putBlob(sql: Runner, bytes: Uint8Array, store: BlobStore = blobs()) {
  await sql`select pg_advisory_xact_lock_shared(hashtextextended(${lockKey(sha256Of(bytes))}, 0))`;
  return store.put(bytes);
}

/** A transaction of the worker that belongs to no household: row-level security shows it no rows. */
export const systemTx = <T>(pool: Sql, fn: (tx: Runner) => Promise<T>) =>
  pool.begin(async (tx) => {
    await tx`select set_config('app.worker', 'on', true)`;
    return fn(tx);
  }) as Promise<T>;

export type Removal = "deleted" | "referenced" | "busy";

/**
 * Run `fn` holding the hash alone, told whether any household has a file with it. `busy` when an upload
 * of these bytes is in flight. `referenced` is anything but an explicit "no" from the database, and a
 * failed lookup throws.
 */
export function withBlobLock<T>(pool: Sql, sha256: string, fn: (referenced: boolean) => Promise<T>): Promise<T | "busy"> {
  return systemTx(pool, async (tx) => {
    const [lock] = await tx`select pg_try_advisory_xact_lock(hashtextextended(${lockKey(sha256)}, 0)) as ok`;
    if (lock?.ok !== true) return "busy" as const;
    const [r] = await tx`select blob_referenced(${sha256}) as referenced`;
    return fn(r?.referenced !== false);
  });
}

/** Delete the blob if no household references it. */
export function removeIfUnreferenced(pool: Sql, sha256: string, store: BlobStore = blobs()): Promise<Removal> {
  return withBlobLock(pool, sha256, async (referenced): Promise<Removal> => {
    if (referenced) return "referenced";
    await store.delete({ sha256 });
    return "deleted";
  });
}
