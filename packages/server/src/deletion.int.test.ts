import { withCtx, type ParsedDoc } from "@finance/core";
import { expect, test } from "bun:test";
import { Hono } from "hono";
import { putBlob, removeIfUnreferenced } from "./blob-gc";
import type { Env } from "./identity";
import { addFile, asOwner, hid, ingest, integration, ownerMiddleware, parseFile, type Db } from "./int-support";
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

const IBAN = "CH9300762011623852957";
const txn = (text: string, amount = -4275) => ({ date: "2025-01-10", amount, text, details: [], boxes: [] });
/** Parse a stored file as a January statement with these bookings. */
const read = (db: Db, fileId: string, txns: unknown[], to = "2025-01-31", account = IBAN) =>
  parseFile(db.sql, fileId, async () => ({ pdf: { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Saldo", x0: 1, y0: 1, x1: 2, y1: 2 }] }, ocr: false }), () =>
    ({ kind: "account", account, reconciled: true, checks: [], opening: 0, closing: (txns as { amount: number }[]).reduce((a, t) => a + t.amount, 0), periodStart: "2025-01-01", periodEnd: to, txns }) as unknown as ParsedDoc);
const evidenceDoc = () =>
  ({ kind: "evidence", doc: "dep", date: "2025-03-31", fields: {}, boxes: [], checks: [], reconciled: true, txns: [], holdings: [], trades: [{ kind: "buy", date: "2025-03-14", isin: "CH0000000001", name: "Muster Fonds", units: 1, price: 1, gross: 100, commission: 5, tax: 0, total: -105 }] }) as unknown as ParsedDoc;
const statementFile = (db: Db, owner: string, name: string) => addFile(db.sql, owner, name, "rep", "application/pdf", pdf(owner + name));
const reparsesOf = async (db: Db, fileId: string) => (await db.sql`select count(*)::int n from jobs where kind = 'parse' and payload->>'fileId' = ${fileId}`)[0]!.n as number;
const textsOf = async (db: Db, fileId: string) => (await db.sql`select text from transactions where file_id = ${fileId} order by text`).map((r) => r.text);
const idOf = async (db: Db, fileId: string, text: string) => (await db.sql`select id from transactions where file_id = ${fileId} and text = ${text}`)[0]!.id as string;

integration("deleting a file another document also supports", (db) => {
  test("a shared booking moves to the other file at once, and a later parse keeps the user's work", async () => {
    const first = await statementFile(db(), "re-anna", "first");
    const second = await statementFile(db(), "re-anna", "second");
    const unrelated = await statementFile(db(), "re-anna", "unrelated");
    // The first ends on the 15th; what the second shows beyond that is new, not a contradiction.
    await read(db(), first, [txn("Pizzeria Roma")], "2025-01-15");
    const later = (text: string, amount: number) => ({ ...txn(text, amount), date: "2025-01-20" });
    const own = [txn("Pizzeria Roma"), later("Essen", -100), later("Zurueck", 100)];
    await read(db(), second, own);
    // Another account: on this one it would be held for lacking the bookings above.
    await read(db(), unrelated, [txn("Miete", -5)], "2025-01-31", "CH5604835012345678009");
    expect(await textsOf(db(), second)).toEqual(["Essen", "Zurueck"]);
    await db().sql`update transactions set category_id = 'food.groceries', category_source = 'user', category_confidence = 1 where file_id = ${second} and text = 'Essen'`;
    await db().sql`insert into reimbursements (household_id, expense_id, income_id) values (${hid(db().sql, "re-anna")}, ${await idOf(db(), second, "Essen")}, ${await idOf(db(), second, "Zurueck")})`;

    expect((await api(db())("re-anna", "DELETE", `/files/${first}`)).status).toBe(200);
    // The shared booking moved to the second at once: nothing to read again.
    expect([await reparsesOf(db(), second), await reparsesOf(db(), unrelated)]).toEqual([0, 0]);
    expect(await textsOf(db(), second)).toEqual(["Essen", "Pizzeria Roma", "Zurueck"]);
    await read(db(), second, own);
    expect(await textsOf(db(), second)).toEqual(["Essen", "Pizzeria Roma", "Zurueck"]);
    const [essen] = await db().sql`select category_id, category_source from transactions where file_id = ${second} and text = 'Essen'`;
    expect(essen).toMatchObject({ category_id: "food.groceries", category_source: "user" });
    const [link] = await db().sql`select expense_id, income_id from reimbursements where household_id = ${hid(db().sql, "re-anna")}`;
    expect(link).toMatchObject({ expense_id: await idOf(db(), second, "Essen"), income_id: await idOf(db(), second, "Zurueck") });
  });

  test("queues the other documents of a trade or fee that goes with the file", async () => {
    const a = await addFile(db().sql, "re-berta", "a.pdf", "dep", "application/pdf", pdf("trade a"));
    const b = await addFile(db().sql, "re-berta", "b.pdf", "dep", "application/pdf", pdf("trade b"));
    const extract = async () => ({ pdf: { pages: [], words: [{ page: 1, text: "x", x0: 1, y0: 1, x1: 2, y1: 2 }] }, ocr: false });
    await parseFile(db().sql, a, extract, evidenceDoc);
    await parseFile(db().sql, b, extract, evidenceDoc);
    await api(db())("re-berta", "DELETE", `/files/${a}`);
    expect(await reparsesOf(db(), b)).toBe(1);
  });

  test("removes what waits for a re-parse of the file, and refuses when it is another member's", async () => {
    const mine = await addFile(db().sql, "re-dora", "d.pdf", "statement", "application/pdf", pdf("carry d"));
    const theirs = await addFile(db().sql, "re-dora", "e.pdf", "statement", "application/pdf", pdf("carry e"));
    const mate = await asOwner(db().sql, "re-dora-mate");
    const carry = (file: string, other: string | null, data: object) =>
      db().sql`insert into reparse_carry (household_id, file_id, other_file_id, data) values (${hid(db().sql, "re-dora")}, ${file}, ${other}, ${db().sql.json(data as never)})`;
    const left = async () => (await db().sql`select count(*)::int n from reparse_carry where household_id = ${hid(db().sql, "re-dora")}`)[0]!.n as number;
    await carry(mine, null, { category: "food.groceries", booking: { privateTo: null } });
    await carry(theirs, mine, { expense: { privateTo: null }, income: { privateTo: mate.userId } });
    const refused = await api(db())("re-dora", "DELETE", `/files/${mine}`);
    expect([refused.status, refused.json.code, await left()]).toEqual([409, "others_private", 2]);
    await db().sql`delete from reparse_carry where other_file_id = ${mine}`;
    expect((await api(db())("re-dora", "DELETE", `/files/${mine}`)).status).toBe(200);
    expect(await left()).toBe(0);
  });

  test("another member's payback link to a private booking refuses the deletion", async () => {
    const shared = await addFile(db().sql, "re-carl", "c.pdf", "statement", "application/pdf", pdf("c"));
    const other = await addFile(db().sql, "re-carl", "p.pdf", "statement", "application/pdf", pdf("p"));
    const mate = await asOwner(db().sql, "re-carl-mate");
    await book(db(), "re-carl", shared, "CH-C1");
    await book(db(), "re-carl", other, "CH-C2", mate.userId);
    const id = async (f: string) => (await db().sql`select id from transactions where file_id = ${f}`)[0]!.id as string;
    await db().sql`insert into reimbursements (household_id, expense_id, income_id) values (${hid(db().sql, "re-carl")}, ${await id(shared)}, ${await id(other)})`;
    const r = await api(db())("re-carl", "DELETE", `/files/${shared}`);
    expect([r.status, r.json.code]).toEqual([409, "others_private"]);
    expect((await db().sql`select count(*)::int n from reimbursements where household_id = ${hid(db().sql, "re-carl")}`)[0]!.n).toBe(1);
  });
});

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

  test("an upload writes the store before its transaction, and survives a delete in between", async () => {
    const app = new Hono<Env>();
    app.use("*", ownerMiddleware(db().sql));
    app.route("/v1", fileRoutes());
    const store = blobs();
    const put = store.put.bind(store);
    const openTransactions: number[] = [];
    let sha = "";
    let removed = "";
    store.put = async (bytes) => {
      const [r] = await db().sql`select count(*)::int n from pg_stat_activity where datname = current_database() and usename = 'finance_app' and state <> 'idle'`;
      openTransactions.push(r!.n as number);
      const done = await put(bytes);
      // A deleter runs right after the first, unlocked write: nothing names the blob yet.
      if (openTransactions.length === 1) removed = await removeIfUnreferenced(db().app, (sha = done.sha256), store);
      return done;
    };
    try {
      const form = new FormData();
      form.append("file", new File([pdf("prestored") as BlobPart], "p.pdf"));
      expect((await app.request("/v1/files", { method: "POST", headers: { "x-owner": "del-jana" }, body: form })).status).toBe(200);
    } finally {
      store.put = put;
    }
    expect(removed).toBe("deleted");
    expect(openTransactions).toEqual([0, 1]);
    expect(await store.has({ sha256: sha })).toBe(true);
  });

  test("an upload whose write ahead of the transaction fails is still stored", async () => {
    const who = await asOwner(db().sql, "del-kurt");
    const app = new Hono<Env>();
    app.use("*", ownerMiddleware(db().sql));
    app.route("/v1", fileRoutes());
    const store = blobs();
    const put = store.put.bind(store);
    let calls = 0;
    store.put = async (bytes) => {
      if (++calls === 1) throw new Error("synthetic store failure");
      return put(bytes);
    };
    try {
      const form = new FormData();
      form.append("file", new File([pdf("flaky") as BlobPart], "f.pdf"));
      expect((await app.request("/v1/files", { method: "POST", headers: { "x-owner": "del-kurt" }, body: form })).status).toBe(200);
    } finally {
      store.put = put;
    }
    const [row] = await db().sql`select sha256 from files where household_id = ${who.householdId}`;
    expect(await store.has({ sha256: row!.sha256 as string })).toBe(true);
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
