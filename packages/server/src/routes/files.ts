import { BlobNotFoundError, bigintsToStrings, jobs, orm, schema, versionOf } from "@finance/core";
import { Hono } from "hono";
import { ingest } from "../ingest";
import { confirmation, type ScanSummary } from "../scan";
import { rawHeaders } from "../raw";
import { categoriesOf, ctxOf, dbOf, txOf, visible, visibleIncomeIds } from "../scope";
import { MAX_UPLOAD } from "../request";
import { blobs } from "../store";

export { MAX_UPLOAD };

import type { Env } from "../identity";
const { and, asc, desc, eq, ilike, inArray, isNull, notInArray, or, sql: q } = orm;
const { accounts, categories, files, jobs: jobsTable, parses, reimbursements, statements, transactions } = schema;

/** The state of a file's latest parse job. */
const latestJob = q<string | null>`(select ${jobsTable.status} from ${jobsTable} where ${jobsTable.kind} = 'parse' and ${jobsTable.payload}->>'fileId' = ${files.id}::text order by ${jobsTable.id} desc limit 1)`;

/** Postgres `date` columns are read as strings; the API has always sent them as ISO timestamps (midnight UTC). */
const asDate = (d: string | null) => (d === null ? null : new Date(d));
const month = (col: typeof transactions.bookingDate) => q<string>`to_char(date_trunc('month', ${col}), 'YYYY-MM')`;

/** Files (upload, list, detail, raw, reparse), the transaction list and the monthly summary. Mounted under /v1, household and user already set. */
export function fileRoutes() {
  const app = new Hono<Env>();

  app.post("/files", async (c) => {
    const body = await c.req.parseBody({ all: true });
    const uploads = ([] as unknown[]).concat(body.file ?? []).filter((f): f is File => f instanceof File);
    if (!uploads.length) return c.json({ error: "no file" }, 400);
    if (uploads.reduce((a, f) => a + f.size, 0) > MAX_UPLOAD) return c.json({ error: "too large" }, 413);
    const results = [];
    for (const f of uploads) results.push(...(await ingest(txOf(c), ctxOf(c), f.name, new Uint8Array(await f.arrayBuffer()))));
    return c.json({ results });
  });

  app.get("/files", async (c) => {
    const rows = await dbOf(c)
      .select({
        id: files.id,
        name: files.name,
        kind: files.kind,
        size: files.size,
        uploaded_at: files.uploadedAt,
        private: q<boolean>`${files.privateTo} is not null`,
        status: parses.status,
        summary: parses.summary,
        checks: parses.checks,
        error: parses.error,
        job: latestJob,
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
      .select({ id: files.id, name: files.name, kind: files.kind, mime: files.mime, size: files.size, uploaded_at: files.uploadedAt, private: q<boolean>`${files.privateTo} is not null` })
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
   * "Book from scan" (RFC 0009): the person confirms the reading they were shown, named by its hash.
   * The worker reads the file again and books only if it reads the same and the gate still holds.
   */
  app.post("/files/:id/confirm-scan", async (c) => {
    const ctx = ctxOf(c);
    const d = dbOf(c);
    const body = await c.req.json<{ hash?: unknown; newAccount?: unknown }>().catch(() => ({}) as { hash?: unknown; newAccount?: unknown });
    const [row] = await d
      .select({ id: files.id, summary: parses.summary })
      .from(files)
      .innerJoin(parses, and(eq(parses.fileId, files.id), eq(parses.current, true), visible(parses, ctx)))
      .where(and(eq(files.id, c.req.param("id")), visible(files, ctx)));
    if (!row) return c.json({ error: "not found" }, 404);
    const scan = (row.summary as { scan?: ScanSummary }).scan;
    if (!scan || !scan.bookable || scan.booked) return c.json({ error: "this document cannot be booked from the scan", code: "not_bookable" }, 409);
    if (body.hash !== scan.hash) return c.json({ error: "the reading has changed", code: "changed" }, 409);
    if (scan.newAccount && body.newAccount !== true) return c.json({ error: "confirm the new account number", code: "new_account" }, 400);
    await d.update(files).set({ ocrConfirmed: confirmation(scan.hash, ctx.userId, scan.newAccount) }).where(and(eq(files.id, row.id), visible(files, ctx)));
    await jobs.enqueue(txOf(c), "parse", { fileId: row.id }, "cpu", ctx.householdId);
    return c.json({ queued: true });
  });

  /** A text PDF held back because it would take a scan's place: the person has seen which and confirms. */
  app.post("/files/:id/replace-scans", async (c) => {
    const ctx = ctxOf(c);
    const d = dbOf(c);
    const body = await c.req.json<{ scans?: unknown }>().catch(() => ({}) as { scans?: unknown });
    const [row] = await d
      .select({ id: files.id, summary: parses.summary })
      .from(files)
      .innerJoin(parses, and(eq(parses.fileId, files.id), eq(parses.current, true), visible(parses, ctx)))
      .where(and(eq(files.id, c.req.param("id")), visible(files, ctx)));
    if (!row) return c.json({ error: "not found" }, 404);
    const held = (row.summary as { replaces?: string[] }).replaces ?? [];
    const shown = Array.isArray(body.scans) ? body.scans : [];
    // The caller must see the bookings that go: the same visibility as their account.
    const seen = held.length ? await d.select({ file: statements.fileId }).from(statements).where(and(inArray(statements.fileId, held), eq(statements.viaOcr, true), visible(statements, ctx))) : [];
    if (!held.length || shown.length !== held.length || !held.every((h) => shown.includes(h) && seen.some((s) => s.file === h))) return c.json({ error: "what would be replaced has changed", code: "changed" }, 409);
    await jobs.enqueue(txOf(c), "parse", { fileId: row.id, replace: { scans: held, userId: ctx.userId } }, "cpu", ctx.householdId);
    return c.json({ queued: true });
  });

  /** Take back a scan's bookings: the confirmation is dropped and the file read again. Originals it held back are queued by the database (022). */
  app.post("/files/:id/unbook-scan", async (c) => {
    const ctx = ctxOf(c);
    const d = dbOf(c);
    const [row] = await d
      .select({ id: files.id })
      .from(files)
      .innerJoin(statements, and(eq(statements.fileId, files.id), eq(statements.viaOcr, true), visible(statements, ctx)))
      .where(and(eq(files.id, c.req.param("id")), visible(files, ctx)))
      .limit(1);
    if (!row) return c.json({ error: "not found" }, 404);
    await d.update(files).set({ ocrConfirmed: null }).where(and(eq(files.id, row.id), visible(files, ctx)));
    await jobs.enqueue(txOf(c), "parse", { fileId: row.id }, "cpu", ctx.householdId);
    return c.json({ queued: true });
  });

  /** "Read scans again" (RFC 0009): documents stored before OCR, or waiting in review. Books nothing by itself. */
  app.post("/files/read-scans", async (c) => {
    const ctx = ctxOf(c);
    const rows = await dbOf(c)
      .select({ id: files.id, job: latestJob })
      .from(files)
      .innerJoin(parses, and(eq(parses.fileId, files.id), eq(parses.current, true), visible(parses, ctx)))
      .where(and(visible(files, ctx), eq(parses.status, "review"), isNull(files.ocrConfirmed), notInArray(files.kind, ["camt053", "csv"]), inArray(files.mime, ["application/pdf", "image/jpeg", "image/png", "image/heic", "image/heif", "image/webp"])));
    const due = rows.filter((r) => r.job !== "queued" && r.job !== "running");
    for (const r of due) await jobs.enqueue(txOf(c), "parse", { fileId: r.id, scansOnly: true }, "cpu", ctx.householdId);
    return c.json({ queued: due.length });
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
   * neither income nor spending, and a linked payback nets its expense instead of being income.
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
        spending: q<string | null>`-sum(${amount}) filter (where ${categories.kind} = 'expense')`,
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
    return c.json({ jobs: counts });
  });

  return app;
}
