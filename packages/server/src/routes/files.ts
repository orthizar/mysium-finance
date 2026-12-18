import { bigintsToStrings, db, jobs, orm, PARSER_VERSION, schema, type Sql } from "@finance/core";
import { Hono } from "hono";
import { ingest } from "../ingest";
import { rawHeaders } from "../raw";
import { pathOf } from "../store";

export const MAX_UPLOAD = 200 * 1024 * 1024;

import type { Env } from "../identity";
const { and, asc, desc, eq, ilike, notInArray, or, sql: q } = orm;
const { accounts, categories, files, jobs: jobsTable, parses, reimbursements, transactions } = schema;

/** Postgres `date` columns are read as strings; the API has always sent them as ISO timestamps (midnight UTC). */
const asDate = (d: string | null) => (d === null ? null : new Date(d));
const month = (col: typeof transactions.bookingDate) => q<string>`to_char(date_trunc('month', ${col}), 'YYYY-MM')`;

/** Files (upload, list, detail, raw, reparse), the transaction list and the monthly summary. Mounted under /v1, owner already set. */
export function fileRoutes(sql: Sql) {
  const app = new Hono<Env>();

  app.post("/files", async (c) => {
    const body = await c.req.parseBody({ all: true });
    const uploads = ([] as unknown[]).concat(body.file ?? []).filter((f): f is File => f instanceof File);
    if (!uploads.length) return c.json({ error: "no file" }, 400);
    if (uploads.reduce((a, f) => a + f.size, 0) > MAX_UPLOAD) return c.json({ error: "too large" }, 413);
    const results = [];
    for (const f of uploads) results.push(...(await ingest(sql, { owner: c.get("owner"), householdId: c.get("householdId") }, f.name, new Uint8Array(await f.arrayBuffer()))));
    return c.json({ results });
  });

  app.get("/files", async (c) => {
    const rows = await db(sql)
      .select({
        id: files.id,
        name: files.name,
        kind: files.kind,
        size: files.size,
        uploaded_at: files.uploadedAt,
        status: parses.status,
        summary: parses.summary,
        checks: parses.checks,
        error: parses.error,
        job: q<string | null>`(select ${jobsTable.status} from ${jobsTable} where ${jobsTable.kind} = 'parse' and ${jobsTable.payload}->>'fileId' = ${files.id}::text order by ${jobsTable.id} desc limit 1)`,
      })
      .from(files)
      .leftJoin(parses, and(eq(parses.fileId, files.id), eq(parses.current, true)))
      .where(eq(files.owner, c.get("owner")))
      .orderBy(desc(q`coalesce((${parses.summary}->>'periodEnd')::date, ${files.uploadedAt}::date)`), files.name);
    return c.json({ files: rows });
  });

  app.get("/files/:id", async (c) => {
    const d = db(sql);
    const [file] = await d
      .select({ id: files.id, name: files.name, kind: files.kind, mime: files.mime, size: files.size, uploaded_at: files.uploadedAt })
      .from(files)
      .where(and(eq(files.id, c.req.param("id")), eq(files.owner, c.get("owner"))));
    if (!file) return c.json({ error: "not found" }, 404);
    const [p] = await d
      .select({ status: parses.status, parser: parses.parser, parser_version: parses.parserVersion, checks: parses.checks, pages: parses.pages, summary: parses.summary, error: parses.error, created_at: parses.createdAt })
      .from(parses)
      .where(and(eq(parses.fileId, file.id), eq(parses.current, true)));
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
      })
      .from(transactions)
      .where(eq(transactions.fileId, file.id))
      .orderBy(asc(transactions.bookingDate), asc(transactions.id));
    const transactionsOut = txns.map((t) => ({ ...t, booking_date: asDate(t.booking_date), value_date: asDate(t.value_date) }));
    return c.json({ file, parse: p ?? null, transactions: bigintsToStrings(transactionsOut), parserVersion: PARSER_VERSION });
  });

  app.get("/files/:id/raw", async (c) => {
    const [file] = await db(sql)
      .select({ sha256: files.sha256, mime: files.mime, name: files.name })
      .from(files)
      .where(and(eq(files.id, c.req.param("id")), eq(files.owner, c.get("owner"))));
    if (!file) return c.json({ error: "not found" }, 404);
    return new Response(Bun.file(pathOf(file.sha256)), { headers: rawHeaders(file.mime, file.name) });
  });

  app.post("/files/:id/reparse", async (c) => {
    const [file] = await db(sql)
      .select({ id: files.id })
      .from(files)
      .where(and(eq(files.id, c.req.param("id")), eq(files.owner, c.get("owner"))));
    if (!file) return c.json({ error: "not found" }, 404);
    await jobs.enqueue(sql, "parse", { fileId: file.id }, "cpu", c.get("householdId"));
    return c.json({ queued: true });
  });

  app.get("/transactions", async (c) => {
    const text = c.req.query("q")?.trim();
    const limit = Math.min(Number(c.req.query("limit") ?? 100), 500);
    const offset = Number(c.req.query("offset") ?? 0);
    const like = text ? `%${text}%` : null;
    const rows = await db(sql)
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
      })
      .from(transactions)
      .innerJoin(accounts, eq(accounts.id, transactions.accountId))
      .where(
        and(
          eq(transactions.owner, c.get("owner")),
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
   * neither income nor spending, and a linked payback nets its expense instead of being income.
   */
  app.get("/summary/monthly", async (c) => {
    const owner = c.get("owner");
    const d = db(sql);
    const amount = transactions.amount;
    const monthOf = month(transactions.bookingDate);
    const rows = await d
      .select({
        month: monthOf,
        income: q<string | null>`sum(${amount}) filter (where ${amount} > 0 and ${categories.kind} = 'income')`,
        spending: q<string | null>`-sum(${amount}) filter (where ${categories.kind} = 'expense')`,
        saved: q<string | null>`-sum(${amount}) filter (where ${categories.kind} = 'savings')`,
      })
      .from(transactions)
      .leftJoin(categories, eq(categories.id, q`coalesce(${transactions.categoryId}, 'other.uncategorised')`))
      .where(and(eq(transactions.owner, owner), notInArray(transactions.id, d.select({ id: reimbursements.incomeId }).from(reimbursements).where(eq(reimbursements.owner, owner)))))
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
      .where(eq(reimbursements.owner, owner))
      .groupBy(q`1`);
    const m = new Map(back.map((b) => [b.month, Number(b.amount)]));
    return c.json({ months: rows.map((r) => ({ ...r, spending: String(Number(r.spending ?? 0) - (m.get(r.month) ?? 0)) })) });
  });

  app.get("/status", async (c) => {
    const counts = await db(sql)
      .select({ requires: jobsTable.requires, status: jobsTable.status, n: q<number>`count(*)::int` })
      .from(jobsTable)
      .groupBy(jobsTable.requires, jobsTable.status);
    return c.json({ jobs: counts });
  });

  return app;
}
