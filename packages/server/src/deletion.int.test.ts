import { withCtx } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";
import { putBlob, removeIfUnreferenced } from "./blob-gc";
import type { Env } from "./identity";
import { addFile, asOwner, hid, ingest, integration, ownerMiddleware, type Db } from "./int-support";
import { fileRoutes } from "./routes/files";
import { blobs } from "./store";

// Deleting files and their originals (RFC 0003). Synthetic data only.

const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.4 synthetic ${text}`);

const api = (db: Db) => {
  const app = new Hono<Env>();
  app.use("*", ownerMiddleware(db.sql));
  app.route("/v1", fileRoutes());
  return async (owner: string, method: string, path: string) => {
    const res = await app.request(`/v1${path}`, { method, headers: { "x-owner": owner } });
    return { status: res.status, json: (await res.json()) as any };
  };
};

const rowsOf = async (db: Db, fileId: string) => {
  const [r] = await db.sql`select
    (select count(*)::int from files where id = ${fileId}) files,
    (select count(*)::int from parses where file_id = ${fileId}) parses,
    (select count(*)::int from statements where file_id = ${fileId}) statements,
    (select count(*)::int from transactions where file_id = ${fileId}) transactions,
    (select count(*)::int from trades where file_id = ${fileId}) trades,
    (select count(*)::int from holdings where file_id = ${fileId}) holdings,
    (select count(*)::int from fees where file_id = ${fileId}) fees`;
  return { ...r };
};
const NONE = { files: 0, parses: 0, statements: 0, transactions: 0, trades: 0, holdings: 0, fees: 0 };

/** One booking (with statement and account) and one fee of a file; `privateTo` as the privacy toggle would tag them. */
async function book(db: Db, owner: string, fileId: string, number: string, privateTo: string | null = null) {
  const h = hid(db.sql, owner);
  const [a] = await db.sql`insert into accounts (household_id, private_to, kind, number) values (${h}, ${privateTo}, 'account', ${number}) returning id`;
  await db.sql`insert into statements (household_id, private_to, account_id, file_id, opening, closing, reconciled) values (${h}, ${privateTo}, ${a!.id}, ${fileId}, 0, 1, true)`;
  await db.sql`insert into transactions (household_id, private_to, account_id, file_id, booking_date, amount, text, dedupe_key) values (${h}, ${privateTo}, ${a!.id}, ${fileId}, '2025-01-01', 1, 'Pizzeria Roma', ${number + fileId})`;
  await db.sql`insert into fees (household_id, private_to, file_id, kind, fee_date, amount, dedupe_key) values (${h}, ${privateTo}, ${fileId}, 'custody', '2025-01-31', 5, ${number + fileId})`;
}
const shaOf = async (db: Db, fileId: string) => (await db.sql`select sha256 from files where id = ${fileId}`)[0]!.sha256 as string;
const queued = async (db: Db, sha256: string) => (await db.sql`select count(*)::int n from jobs where kind = 'blob-delete' and payload->>'sha256' = ${sha256}`)[0]!.n as number;

integration("deleting a file and its original", (db) => {
  test("removes the file with everything read from it, and queues the original", async () => {
    const id = await addFile(db().sql, "del-anna", "a.pdf", "statement", "application/pdf", pdf("a"));
    await book(db(), "del-anna", id, "CH-A");
    await db().sql`insert into parses (household_id, file_id, parser, parser_version, status) values (${hid(db().sql, "del-anna")}, ${id}, 'p', 'v', 'ok')`;
    const sha = await shaOf(db(), id);
    const r = await api(db())("del-anna", "DELETE", `/files/${id}`);
    expect(r).toEqual({ status: 200, json: { deleted: true } });
    expect(await rowsOf(db(), id)).toEqual(NONE);
    expect(await queued(db(), sha)).toBe(1);
    expect(await blobs().has({ sha256: sha })).toBe(true); // not before the job
    expect(await removeIfUnreferenced(db().app, sha)).toBe("deleted");
    expect(await blobs().has({ sha256: sha })).toBe(false);
    expect((await api(db())("del-anna", "DELETE", `/files/${id}`)).status).toBe(404);
    expect((await api(db())("del-anna", "DELETE", "/files/not-a-uuid")).status).toBe(404);
  });

  test("another household's file, and another member's private file, are not found", async () => {
    const id = await addFile(db().sql, "del-berta", "b.pdf", "statement", "application/pdf", pdf("b"));
    expect((await api(db())("del-carl", "DELETE", `/files/${id}`)).status).toBe(404);
    const other = await asOwner(db().sql, "del-berta-mate");
    await db().sql`update files set private_to = ${other.userId} where id = ${id}`;
    expect((await api(db())("del-berta", "DELETE", `/files/${id}`)).status).toBe(404);
    expect((await rowsOf(db(), id)).files).toBe(1);
  });

  test("a shared file holding another member's private rows is refused and nothing is removed", async () => {
    const id = await addFile(db().sql, "del-dora", "d.pdf", "statement", "application/pdf", pdf("d"));
    const mate = await asOwner(db().sql, "del-dora-mate");
    await book(db(), "del-dora", id, "CH-D1");
    await book(db(), "del-dora", id, "CH-D2", mate.userId);
    const r = await api(db())("del-dora", "DELETE", `/files/${id}`);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("others_private");
    expect(await rowsOf(db(), id)).toMatchObject({ files: 1, statements: 2, transactions: 2, fees: 2 });
    expect(await queued(db(), await shaOf(db(), id))).toBe(0);
  });

  test("the caller's own private rows are deleted with the file", async () => {
    const id = await addFile(db().sql, "del-ella", "e.pdf", "statement", "application/pdf", pdf("e"));
    const me = await asOwner(db().sql, "del-ella");
    await db().sql`update files set private_to = ${me.userId} where id = ${id}`;
    await book(db(), "del-ella", id, "CH-E", me.userId);
    expect((await api(db())("del-ella", "DELETE", `/files/${id}`)).status).toBe(200);
    expect(await rowsOf(db(), id)).toEqual(NONE);
  });

  test("a blob another household also has is kept", async () => {
    const a = await addFile(db().sql, "del-fritz", "f.pdf", "statement", "application/pdf", pdf("same"));
    const b = await addFile(db().sql, "del-gina", "g.pdf", "statement", "application/pdf", pdf("same"));
    const sha = await shaOf(db(), a);
    await api(db())("del-fritz", "DELETE", `/files/${a}`);
    expect(await removeIfUnreferenced(db().app, sha)).toBe("referenced");
    expect(await blobs().has({ sha256: sha })).toBe(true);
    await api(db())("del-gina", "DELETE", `/files/${b}`);
    expect(await removeIfUnreferenced(db().app, sha)).toBe("deleted");
  });

  test("an upload of the same bytes in flight keeps the blob, and after a delete an upload stores it again", async () => {
    const bytes = pdf("race");
    const who = await asOwner(db().sql, "del-hans");
    const sha = (await blobs().put(bytes)).sha256; // an orphan of an earlier delete
    let release!: () => void;
    const wait = new Promise<void>((r) => (release = r));
    let stored!: () => void;
    const isStored = new Promise<void>((r) => (stored = r));
    // An upload that has stored its blob and not yet committed its row.
    const upload = withCtx(db().app, who, async (tx) => {
      await putBlob(tx, bytes);
      await tx`insert into files (household_id, sha256, name, mime, size, kind) values (${who.householdId}, ${sha}, 'h.pdf', 'application/pdf', ${bytes.length}, 'statement')`;
      stored();
      await wait;
    });
    await isStored;
    expect(await removeIfUnreferenced(db().app, sha)).toBe("busy");
    release();
    await upload;
    expect(await removeIfUnreferenced(db().app, sha)).toBe("referenced");
    expect(await blobs().has({ sha256: sha })).toBe(true);

    const later = pdf("race, deleted first");
    const gone = (await blobs().put(later)).sha256;
    expect(await removeIfUnreferenced(db().app, gone)).toBe("deleted");
    await ingest(db().sql, who, "later.pdf", later);
    expect(await blobs().has({ sha256: gone })).toBe(true);
  });

  test("a failed or blind lookup deletes nothing", async () => {
    const sha = (await blobs().put(pdf("fail"))).sha256;
    await db().sql`alter policy owner_read on files rename to owner_read_off`;
    try {
      expect(removeIfUnreferenced(db().app, sha)).rejects.toThrow("cannot see every row");
      await Bun.sleep(200);
    } finally {
      await db().sql`alter policy owner_read_off on files rename to owner_read`;
    }
    expect(await blobs().has({ sha256: sha })).toBe(true);
    // A request can never ask what other households hold.
    const who = await asOwner(db().sql, "del-ida");
    expect(withCtx(db().app, who, (tx) => tx`select blob_referenced(${sha})`)).rejects.toThrow("worker only");
  });
});
