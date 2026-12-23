import { BlobNotFoundError, bigintsToStrings, jobs, orm, schema, UNCATEGORISED, versionOf } from "@finance/core";
import { Hono } from "hono";
import { ingest } from "../ingest";
import { lockReparse } from "../keep-user-data";
import { storageReport } from "../scrub";
import { rawHeaders } from "../raw";
import { asHint } from "../route";
import { categoriesOf, ctxOf, dbOf, lockPrivacy, netsSpending, txOf, visible, visibleIncomeIds } from "../scope";
import { MAX_UPLOAD, uploadsOf } from "../request";
import { fail } from "./errors";
import { blobs } from "../store";

export { MAX_UPLOAD };

import type { Env } from "../identity";
const { and, asc, desc, eq, ilike, notInArray, or, sql: q } = orm;
const { accounts, categories, files, jobs: jobsTable, parses, reimbursements, transactions } = schema;

/** Postgres `date` columns are read as strings; the API has always sent them as ISO timestamps (midnight UTC). */
const asDate = (d: string | null) => (d === null ? null : new Date(d));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const month = (col: typeof transactions.bookingDate) => q<string>`to_char(date_trunc('month', ${col}), 'YYYY-MM')`;

/** Files (upload, list, detail, raw, reparse, delete), the transaction list and the monthly summary. Mounted under /v1, household and user already set. */
export function fileRoutes() {
  const app = new Hono<Env>();

  app.post("/files", async (c) => {
    const uploads = await uploadsOf(c);
    if (!uploads.length) return c.json({ error: "no file" }, 400);
    if (uploads.reduce((a, f) => a + f.size, 0) > MAX_UPLOAD) return c.json({ error: "too large" }, 413);
    const results = [];
    const hint = asHint((await c.req.parseBody({ all: true })).hint);
    for (const f of uploads) results.push(...(await ingest(txOf(c), ctxOf(c), { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), source: "web", hint })));
    return c.json({ results });
  });

  app.get("/files", async (c) => {
    const rows = await dbOf(c)
      .select({
        id: files.id,
        name: files.name,
        kind: files.kind,
        state: files.state,
        size: files.size,
        uploaded_at: files.uploadedAt,
        private: q<boolean>`${files.privateTo} is not null`,
        status: parses.status,
        summary: parses.summary,
        checks: parses.checks,
        error: parses.error,
        job: q<string | null>`(select ${jobsTable.status} from ${jobsTable} where ${jobsTable.kind} = 'parse' and ${jobsTable.payload}->>'fileId' = ${files.id}::text order by ${jobsTable.id} desc limit 1)`,
      })
      .from(files)
      .leftJoin(parses, and(eq(parses.fileId, files.id), eq(parses.current, true)))
      .where(visible(files, ctxOf(c)))
      .orderBy(desc(q`coalesce((${parses.summary}->>'periodEnd')::date, ${files.uploadedAt}::date)`), files.name);
    return c.json({ files: rows });
  });

  app.get("/files/:id", async (c) => {
    const d = dbOf(c);
    const ctx = ctxOf(c);
    const [file] = await d
      .select({ id: files.id, name: files.name, kind: files.kind, state: files.state, doc_type: files.docType, detection: files.detection, mime: files.mime, size: files.size, uploaded_at: files.uploadedAt, private: q<boolean>`${files.privateTo} is not null` })
      .from(files)
      .where(and(eq(files.id, c.req.param("id")), visible(files, ctx)));
    if (!file) return c.json({ error: "not found" }, 404);
    const [p] = await d
      .select({ status: parses.status, parser: parses.parser, parser_version: parses.parserVersion, checks: parses.checks, pages: parses.pages, summary: parses.summary, error: parses.error, created_at: parses.createdAt })
      .from(parses)
      .where(and(eq(parses.fileId, file.id), visible(parses, ctx), eq(parses.current, true)));
    const txns = await d
      .select({
        id: transactions.id,
        booking_date: transactions.bookingDate,
        value_date: transactions.valueDate,
        amount: transactions.amount,
        text: transactions.text,
        details: transactions.details,
        counterparty: transactions.counterparty,
        category_hint: transactions.categoryHint,
        fx: transactions.fx,
        boxes: transactions.boxes,
        private: q<boolean>`${transactions.privateTo} is not null`,
      })
      .from(transactions)
      .where(and(eq(transactions.fileId, file.id), visible(transactions, ctx)))
      .orderBy(asc(transactions.bookingDate), asc(transactions.id));
    const transactionsOut = txns.map((t) => ({ ...t, booking_date: asDate(t.booking_date), value_date: asDate(t.value_date) }));
    return c.json({ file, parse: p ?? null, transactions: bigintsToStrings(transactionsOut), parserVersion: versionOf(p?.parser) });
  });

  app.get("/files/:id/raw", async (c) => {
    const [file] = await dbOf(c)
      .select({ sha256: files.sha256, mime: files.mime, name: files.name })
      .from(files)
      .where(and(eq(files.id, c.req.param("id")), visible(files, ctxOf(c))));
    if (!file) return c.json({ error: "not found" }, 404);
    let body: ReadableStream<Uint8Array>;
    try {
      body = await blobs().stream(file);
    } catch (e) {
      // A row without its original: tell the operator. Any other failure of the store is a 500.
      if (!(e instanceof BlobNotFoundError)) throw e;
      console.error(`[files] ${e.message}`);
      return c.json({ error: "not found" }, 404);
    }
    return new Response(body, { headers: rawHeaders(file.mime, file.name) });
  });

  app.post("/files/:id/reparse", async (c) => {
    const [file] = await dbOf(c)
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.id, c.req.param("id")), visible(files, ctxOf(c))));
    if (!file) return c.json({ error: "not found" }, 404);
    await jobs.enqueue(txOf(c), "parse", { fileId: file.id }, "cpu", c.get("householdId"));
    return c.json({ queued: true });
  });

  /**
   * Delete a file: its row and, by cascade, its parses, statements, bookings, trades, holdings and fees.
   * The worker removes the original after this commits, if no household has a file with the same bytes.
   */
  app.delete("/files/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID.test(id)) return fail(c, "not_found");
    const ctx = ctxOf(c);
    const sql = txOf(c);
    await lockReparse(dbOf(c), ctx.householdId); // no parse is moving what a person entered; taken before any row lock, as a parse does
    await lockPrivacy(sql, ctx.householdId); // no account turns private between the check and the delete
    // The row lock holds off a parse that is writing this file's bookings.
    const [file] = await dbOf(c).select({ sha256: files.sha256 }).from(files).where(and(eq(files.id, id), visible(files, ctx))).for("update");
    if (!file) return fail(c, "not_found");
    // Nobody links a payback to these bookings between the check and the delete.
    await dbOf(c).select({ id: transactions.id }).from(transactions).where(and(eq(transactions.fileId, id), visible(transactions, ctx))).for("update");
    const [others] = await sql`select file_has_foreign_private_rows(${id}) as found`;
    if (others?.found !== false) return fail(c, "others_private");
    // What another document also shows was stored once: read those again when this one is gone.
    for (const f of await sql`select files_supporting(${id}) as id`) await jobs.enqueue(sql, "parse", { fileId: f.id }, "cpu", ctx.householdId);
    await dbOf(c).delete(files).where(and(eq(files.id, id), visible(files, ctx)));
    await jobs.enqueue(sql, "blob-delete", { sha256: file.sha256 }, "cpu", ctx.householdId);
    return c.json({ deleted: true });
  });

  app.get("/transactions", async (c) => {
    const text = c.req.query("q")?.trim();
    const limit = Math.min(Number(c.req.query("limit") ?? 100), 500);
    const offset = Number(c.req.query("offset") ?? 0);
    const like = text ? `%${text}%` : null;
    const ctx = ctxOf(c);
    const rows = await dbOf(c)
      .select({
        id: transactions.id,
        booking_date: transactions.bookingDate,
        amount: transactions.amount,
        text: transactions.text,
        counterparty: transactions.counterparty,
        category_hint: transactions.categoryHint,
        category_id: transactions.categoryId,
        fx: transactions.fx,
        file_id: transactions.fileId,
        account_kind: accounts.kind,
        account: accounts.number,
        private: q<boolean>`${transactions.privateTo} is not null`,
      })
      .from(transactions)
      .innerJoin(accounts, and(eq(accounts.id, transactions.accountId), visible(accounts, ctx)))
      .where(
        and(
          visible(transactions, ctx),
          like === null ? undefined : or(ilike(transactions.text, like), ilike(transactions.counterparty, like), ilike(transactions.categoryHint, like)),
        ),
      )
      .orderBy(desc(transactions.bookingDate), asc(transactions.id))
      .limit(limit)
      .offset(offset);
    return c.json({ transactions: bigintsToStrings(rows.map((r) => ({ ...r, booking_date: asDate(r.booking_date) }))) });
  });

  /**
   * Monthly in/out by category kind: transfers between own accounts and saving/investing are
   * neither income nor spending, and a linked payback nets its expense instead of being income. Unlinked
   * money in under an expense category is a refund there; uncategorised money in counts as neither.
   */
  app.get("/summary/monthly", async (c) => {
    const ctx = ctxOf(c);
    const d = dbOf(c);
    const amount = transactions.amount;
    const monthOf = month(transactions.bookingDate);
    const rows = await d
      .select({
        month: monthOf,
        income: q<string | null>`sum(${amount}) filter (where ${amount} > 0 and ${categories.kind} = 'income')`,
        spending: q<string | null>`-sum(${amount}) filter (where ${categories.kind} = 'expense' and ${netsSpending(transactions)})`,
        saved: q<string | null>`-sum(${amount}) filter (where ${categories.kind} = 'savings')`,
      })
      .from(transactions)
      .leftJoin(categories, and(eq(categories.id, q`coalesce(${transactions.categoryId}, 'other.uncategorised')`), categoriesOf(ctx.householdId)))
      .where(and(visible(transactions, ctx), notInArray(transactions.id, visibleIncomeIds(d, ctx))))
      .groupBy(q`1`)
      .orderBy(q`1`);
    // Reimbursement income is subtracted from the month of the expense it pays back.
    const e = d.select().from(transactions).as("e");
    const i = d.select().from(transactions).as("i");
    const back = await d
      .select({ month: q<string>`to_char(date_trunc('month', ${e.bookingDate}), 'YYYY-MM')`, amount: q<string>`sum(${i.amount})` })
      .from(reimbursements)
      .innerJoin(e, eq(e.id, reimbursements.expenseId))
      .innerJoin(i, eq(i.id, reimbursements.incomeId))
      // Only what is spending can be netted: a payback of a transfer or a saving lowers neither.
      .innerJoin(categories, and(eq(categories.id, q`coalesce(${e.categoryId}, ${UNCATEGORISED})`), categoriesOf(ctx.householdId), eq(categories.kind, "expense")))
      .where(and(visible(reimbursements, ctx), visible(e, ctx), visible(i, ctx)))
      .groupBy(q`1`);
    const m = new Map(back.map((b) => [b.month, Number(b.amount)]));
    return c.json({ months: rows.map((r) => ({ ...r, spending: String(Number(r.spending ?? 0) - (m.get(r.month) ?? 0)) })) });
  });

  app.get("/status", async (c) => {
    // The household's own jobs only: queue depth of other households is not for sharing.
    const counts = await dbOf(c)
      .select({ requires: jobsTable.requires, status: jobsTable.status, n: q<number>`count(*)::int` })
      .from(jobsTable)
      .where(visible(jobsTable, ctxOf(c)))
      .groupBy(jobsTable.requires, jobsTable.status);
    return c.json({ jobs: counts, storage: await storageReport(txOf(c), dbOf(c), ctxOf(c)) });
  });

  return app;
}
