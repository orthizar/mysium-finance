import { BlobNotFoundError, alias, bigintsToStrings, jobs, orm, registry, schema, UNCATEGORISED, versionOf } from "@finance/core";
import { Hono, type Context } from "hono";
import { chosen } from "../choice";
import { ingest, zipBudget } from "../ingest";
import { lockReparse } from "../keep-user-data";
import { storageReport } from "../scrub";
import { confirmation, type ScanSummary } from "../scan";
import { rawHeaders } from "../raw";
import { asHint } from "../route";
import { isPersonal } from "../sharing";
import { categoriesOf, counted, ctxOf, dbOf, lockPrivacy, netsSpending, txOf, visible, visibleIncomeIds } from "../scope";
import { settleInRequest } from "../settle";
import { MAX_UPLOAD, uploadsOf } from "../request";
import { fail } from "./errors";
import { blobs } from "../store";

export { MAX_UPLOAD };

import type { Env } from "../identity";
const { and, asc, desc, eq, ilike, inArray, gt, isNotNull, isNull, notInArray, or, sql: q } = orm;
const { accounts, categories, fees, files, holdings, jobs: jobsTable, parses, reimbursements, statements, trades, tradesChf, transactions, transactionsChf, receipts } = schema;

/** The state of a file's latest parse job. */
const latestJob = q<string | null>`(select ${jobsTable.status} from ${jobsTable} where ${jobsTable.kind} = 'parse' and ${jobsTable.payload}->>'fileId' = ${files.id}::text order by ${jobsTable.id} desc limit 1)`;

/** Postgres `date` columns are read as strings; the API has always sent them as ISO timestamps (midnight UTC). */
const asDate = (d: string | null) => (d === null ? null : new Date(d));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const month = (col: typeof transactions.bookingDate) => q<string>`to_char(date_trunc('month', ${col}), 'YYYY-MM')`;

/**
 * The switch the uploader gets on a personal document: share it, or take it back. A file that was
 * held private by default and turned out to hold no bookings can be shared too.
 */
async function privacySwitch(c: Context<Env>, file: { id: string; kind: string; uploadedBy: string | null; privateTo: string | null; sharing: string | null }) {
  if (file.uploadedBy !== ctxOf(c).userId) return null;
  if (!file.privateTo) return isPersonal(file.kind) ? "make-private" : null;
  if (isPersonal(file.kind)) return "make-shared";
  return file.sharing && !(await hasRecords(c, file.id)) ? "make-shared" : null;
}

/** Parsers read PDFs, and photos through OCR; XML and CSV have routes of their own. */
const readable = (mime: string) => mime === "application/pdf" || mime.startsWith("image/");

/**
 * Whether anything that counts was stored from the file; the review inbox actions never touch such a
 * file. Trades and holdings count only once a parse of it has reconciled: older versions also stored
 * them from parses that did not.
 */
async function hasRecords(c: Context<Env>, fileId: string) {
  const [ok] = await dbOf(c).select({ id: parses.id }).from(parses).where(and(eq(parses.fileId, fileId), eq(parses.status, "ok"), visible(parses, ctxOf(c)))).limit(1);
  for (const t of ok ? [statements, transactions, fees, trades, holdings] : [statements, transactions, fees]) {
    const [row] = await dbOf(c).select({ id: t.id }).from(t).where(and(eq(t.fileId, fileId), visible(t, ctxOf(c)))).limit(1);
    if (row) return true;
  }
  // A receipt's applied split counts in spending, and its document must stay a receipt to take it back.
  const [split] = await dbOf(c).select({ id: receipts.id }).from(receipts).where(and(eq(receipts.fileId, fileId), eq(receipts.status, "applied"), visible(receipts, ctxOf(c)))).limit(1);
  return !!split;
}

/** Remove the trades and holdings that never reconciled, once the user decides what the document is. */
async function dropUnreconciled(c: Context<Env>, fileId: string) {
  for (const t of [trades, holdings]) await dbOf(c).delete(t).where(and(eq(t.fileId, fileId), visible(t, ctxOf(c))));
}

/** The file of a review inbox action, its row locked against a parse job writing at the same time; or the refusal. */
async function actionable(c: Context<Env>) {
  const [file] = await dbOf(c)
    .select({ id: files.id, mime: files.mime, state: files.state })
    .from(files)
    .where(and(eq(files.id, c.req.param("id")!), visible(files, ctxOf(c))))
    .for("update");
  if (!file) return { refused: c.json({ error: "not found" }, 404) };
  if (file.state === "parsed" || (await hasRecords(c, file.id))) return { refused: c.json({ error: "the document is already booked", code: "already_parsed" }, 409) };
  return { file };
}

/** Files (upload, list, detail, raw, reparse, review actions, delete), the transaction list and the monthly summary. Mounted under /v1, household and user already set. */
export function fileRoutes() {
  const app = new Hono<Env>();

  app.post("/files", async (c) => {
    const uploads = await uploadsOf(c);
    if (!uploads.length) return c.json({ error: "no file" }, 400);
    if (uploads.reduce((a, f) => a + f.size, 0) > MAX_UPLOAD) return c.json({ error: "too large" }, 413);
    const body = await c.req.parseBody({ all: true });
    const hint = asHint(body.hint);
    const picked = typeof body.mapping === "string" && body.mapping ? body.mapping : undefined;
    const results = [];
    const budget = zipBudget();
    for (const f of uploads) results.push(...(await ingest(txOf(c), ctxOf(c), { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()), source: "web", hint, csvMapping: picked }, budget)));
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
    const [found] = await d
      .select({ id: files.id, name: files.name, kind: files.kind, state: files.state, doc_type: files.docType, detection: files.detection, mime: files.mime, size: files.size, uploaded_at: files.uploadedAt, private: q<boolean>`${files.privateTo} is not null`, uploadedBy: files.uploadedBy, privateTo: files.privateTo, sharing: files.sharing, all_time: files.allTime })
      .from(files)
      .where(and(eq(files.id, c.req.param("id")), visible(files, ctx)));
    if (!found) return c.json({ error: "not found" }, 404);
    const { uploadedBy, privateTo, sharing, all_time, ...file } = found;
    const privacy = await privacySwitch(c, { ...found });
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
        currency: transactions.currency,
        amount_chf: transactionsChf.amountChf,
        text: transactions.text,
        details: transactions.details,
        counterparty: transactions.counterparty,
        category_hint: transactions.categoryHint,
        fx: transactions.fx,
        boxes: transactions.boxes,
        private: q<boolean>`${transactions.privateTo} is not null`,
      })
      .from(transactions)
      .innerJoin(transactionsChf, eq(transactionsChf.id, transactions.id))
      .where(and(eq(transactions.fileId, file.id), visible(transactions, ctx)))
      .orderBy(asc(transactions.bookingDate), asc(transactions.id));
    // A crypto export's trades: the only place they are shown. Own currency first, francs beside it.
    const traded = file.kind === "revolut_crypto_csv"
      ? await d
          .select({
            id: trades.id,
            date: trades.tradeDate,
            kind: trades.kind,
            isin: trades.isin,
            units: q<string>`trim_scale(${trades.units})::text`,
            price: q<string>`trim_scale(${trades.price})::text`,
            currency: trades.currency,
            total: q<string>`${trades.total}::text`,
            commission: q<string>`${trades.commission}::text`,
            total_chf: q<string | null>`${tradesChf.totalChf}::text`,
          })
          .from(trades)
          .innerJoin(tradesChf, eq(tradesChf.id, trades.id))
          .where(and(eq(trades.fileId, file.id), visible(trades, ctx)))
          .orderBy(asc(trades.tradeDate), asc(trades.dedupeKey))
      : undefined;
    const transactionsOut = txns.map((t) => ({ ...t, booking_date: asDate(t.booking_date), value_date: asDate(t.value_date) }));
    const open = file.state !== "parsed" && !(await hasRecords(c, file.id));
    const actions = {
      classify: open && readable(file.mime) ? registry.map((r) => ({ id: r.id, kind: r.kind })) : [],
      archive: open && file.state !== "archived",
      unarchive: file.state === "archived",
    };
    return c.json({ file: traded ? { ...file, all_time } : file, parse: p ?? null, transactions: bigintsToStrings(transactionsOut), ...(traded ? { trades: traded } : {}), parserVersion: versionOf(p?.parser), actions, privacy });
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

  /** Share a personal document with the household, or take it back. Its uploader only. */
  app.patch("/files/:id/privacy", async (c) => {
    const id = c.req.param("id");
    const body = (await c.req.json().catch(() => null)) as { private?: unknown } | null;
    if (typeof body?.private !== "boolean") return fail(c, "invalid");
    if (!UUID.test(id)) return fail(c, "not_found");
    const ctx = ctxOf(c);
    await lockPrivacy(txOf(c), ctx.householdId);
    const [file] = await dbOf(c)
      .select({ id: files.id, kind: files.kind, uploadedBy: files.uploadedBy, privateTo: files.privateTo, sharing: files.sharing })
      .from(files)
      .where(and(eq(files.id, id), visible(files, ctx)))
      .for("update");
    if (!file) return fail(c, "not_found");
    if (file.uploadedBy !== ctx.userId) return c.json({ error: "only the uploader can change this", code: "not_uploader" }, 403);
    if ((await privacySwitch(c, file)) !== (body.private ? "make-private" : "make-shared")) return fail(c, "no_change");
    const to = body.private ? ctx.userId : null;
    await dbOf(c).update(files).set({ privateTo: to, sharing: "chosen" }).where(and(eq(files.id, id), visible(files, ctx)));
    await dbOf(c).update(receipts).set({ privateTo: to }).where(and(eq(receipts.fileId, id), visible(receipts, ctx)));
    return c.json({ private: body.private });
  });

  /** "This is my all-time export" (Revolut crypto): the file is read again, and quantities held are derived. */
  app.patch("/files/:id/all-time", async (c) => {
    const id = c.req.param("id");
    const body = (await c.req.json().catch(() => null)) as { allTime?: unknown } | null;
    if (typeof body?.allTime !== "boolean") return fail(c, "invalid");
    if (!UUID.test(id)) return fail(c, "not_found");
    const [file] = await dbOf(c)
      .select({ id: files.id, kind: files.kind })
      .from(files)
      .where(and(eq(files.id, id), visible(files, ctxOf(c))))
      .for("update");
    if (!file) return fail(c, "not_found");
    if (file.kind !== "revolut_crypto_csv") return c.json({ error: "only a crypto export can be marked", code: "unsupported_type" }, 400);
    await dbOf(c).update(files).set({ allTime: body.allTime }).where(and(eq(files.id, id), visible(files, ctxOf(c))));
    await jobs.enqueue(txOf(c), "parse", { fileId: id }, "cpu", c.get("householdId"));
    return c.json({ queued: true });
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
    // Phone events the file's lines confirmed are unconfirmed again, at once.
    await settleInRequest(sql, ctx.householdId, ctx.userId);
    await jobs.enqueue(sql, "blob-delete", { sha256: file.sha256 }, "cpu", ctx.householdId);
    return c.json({ deleted: true });
  });

  /** "This is a …": parse again with this parser. The choice is kept, so a later reparse uses it too. */
  app.post("/files/:id/classify", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { parser?: unknown } | null;
    const parser = registry.find((r) => r.id === body?.parser);
    if (!parser) return c.json({ error: "unknown parser", code: "unknown_parser" }, 400);
    const { file, refused } = await actionable(c);
    if (refused) return refused;
    if (!readable(file.mime)) return c.json({ error: "no parser reads this file type", code: "unsupported_type" }, 400);
    await dropUnreconciled(c, file.id);
    await dbOf(c)
      .update(files)
      .set({ detection: [chosen(parser.id)], state: "queued" })
      .where(and(eq(files.id, file.id), visible(files, ctxOf(c))));
    await jobs.enqueue(txOf(c), "parse", { fileId: file.id }, "cpu", c.get("householdId"));
    return c.json({ queued: true });
  });

  /** "Keep as document": no bookings, out of the review inbox, and no parse job touches it again. */
  app.post("/files/:id/archive", async (c) => {
    const { file, refused } = await actionable(c);
    if (refused) return refused;
    await dropUnreconciled(c, file.id);
    await dbOf(c).update(files).set({ state: "archived" }).where(and(eq(files.id, file.id), visible(files, ctxOf(c))));
    return c.json({ state: "archived" });
  });

  /** Undo "keep as document": the parse job decides again where the file stands. */
  app.post("/files/:id/unarchive", async (c) => {
    const { file, refused } = await actionable(c);
    if (refused) return refused;
    if (file.state !== "archived") return c.json({ error: "the document is not archived", code: "not_archived" }, 409);
    await dbOf(c).update(files).set({ state: "queued" }).where(and(eq(files.id, file.id), visible(files, ctxOf(c))));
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
      .select({ id: files.id, state: files.state, summary: parses.summary })
      .from(files)
      .innerJoin(parses, and(eq(parses.fileId, files.id), eq(parses.current, true), visible(parses, ctx)))
      .where(and(eq(files.id, c.req.param("id")), visible(files, ctx)));
    if (!row) return c.json({ error: "not found" }, 404);
    const scan = (row.summary as { scan?: ScanSummary }).scan;
    // Kept as a document: no parse job would act on the confirmation, and it must not wait for one.
    if (row.state === "archived" || !scan || !scan.bookable || scan.booked) return c.json({ error: "this document cannot be booked from the scan", code: "not_bookable" }, 409);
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
      .select({ id: files.id, state: files.state, summary: parses.summary })
      .from(files)
      .innerJoin(parses, and(eq(parses.fileId, files.id), eq(parses.current, true), visible(parses, ctx)))
      .where(and(eq(files.id, c.req.param("id")), visible(files, ctx)));
    if (!row) return c.json({ error: "not found" }, 404);
    const held = row.state === "archived" ? [] : ((row.summary as { replaces?: string[] }).replaces ?? []);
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
      .where(and(visible(files, ctx), eq(parses.status, "review"), notInArray(files.state, ["archived"]), isNull(files.ocrConfirmed), notInArray(files.kind, ["camt053", "csv"]), inArray(files.mime, ["application/pdf", "image/jpeg", "image/png", "image/heic", "image/heif", "image/webp"])));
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
        currency: transactions.currency,
        amount_chf: transactionsChf.amountChf,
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
      .innerJoin(transactionsChf, eq(transactionsChf.id, transactions.id))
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
    // In francs (RFC 0012). A booking without a rate is in no sum, and neither is an expense one of
    // whose paybacks has none: netted as one, or not at all. Its month is still listed.
    const chf = transactionsChf.amountChf;
    const unrated = d
      .select({ id: reimbursements.expenseId })
      .from(reimbursements)
      .innerJoin(transactions, and(eq(transactions.id, reimbursements.incomeId), visible(transactions, ctx), isNull(transactions.held)))
      .innerJoin(transactionsChf, eq(transactionsChf.id, transactions.id))
      .where(and(visible(reimbursements, ctx), isNull(transactionsChf.amountChf)));
    // The kind a booking counts as; only an expense is netted with what was paid back to it.
    const kindOfBooking = and(eq(categories.id, q`coalesce(${transactions.categoryId}, ${UNCATEGORISED})`), categoriesOf(ctx.householdId));
    // Expenses left out of `spending` for lack of a rate, their own or a payback's.
    const broken = d
      .select({ id: transactions.id })
      .from(transactions)
      .innerJoin(transactionsChf, eq(transactionsChf.id, transactions.id))
      .innerJoin(categories, kindOfBooking)
      .where(
        and(
          visible(transactions, ctx),
          counted(transactions),
          eq(categories.kind, "expense"),
          netsSpending(transactions),
          or(isNull(transactionsChf.amountChf), inArray(transactions.id, unrated)),
        ),
      );
    const monthOf = month(transactions.bookingDate);
    const rows = await d
      .select({
        month: monthOf,
        income: q<string | null>`sum(${chf}) filter (where ${chf} > 0 and ${categories.kind} = 'income')`,
        spending: q<string | null>`-sum(${chf}) filter (where ${categories.kind} = 'expense' and ${netsSpending(transactions)} and ${transactions.id} not in (${unrated}))`,
        saved: q<string | null>`-sum(${chf}) filter (where ${categories.kind} = 'savings')`,
      })
      .from(transactions)
      .innerJoin(transactionsChf, eq(transactionsChf.id, transactions.id))
      .leftJoin(categories, and(eq(categories.id, q`coalesce(${transactions.categoryId}, 'other.uncategorised')`), categoriesOf(ctx.householdId)))
      .where(and(visible(transactions, ctx), counted(transactions), notInArray(transactions.id, visibleIncomeIds(d, ctx))))
      .groupBy(q`1`)
      .orderBy(q`1`);
    // Reimbursement income is subtracted from the month of the expense it pays back.
    const e = d.select().from(transactions).as("e");
    const i = d.select().from(transactions).as("i");
    const ec = alias(transactionsChf, "ec");
    const ic = alias(transactionsChf, "ic");
    const back = await d
      .select({ month: q<string>`to_char(date_trunc('month', ${e.bookingDate}), 'YYYY-MM')`, amount: q<string>`sum(${ic.amountChf})` })
      .from(reimbursements)
      .innerJoin(e, eq(e.id, reimbursements.expenseId))
      .innerJoin(i, eq(i.id, reimbursements.incomeId))
      .innerJoin(ec, eq(ec.id, e.id))
      .innerJoin(ic, eq(ic.id, i.id))
      // Only what is spending can be netted: a payback of a transfer or a saving lowers neither.
      .innerJoin(categories, and(eq(categories.id, q`coalesce(${e.categoryId}, ${UNCATEGORISED})`), categoriesOf(ctx.householdId), eq(categories.kind, "expense")))
      .where(and(visible(reimbursements, ctx), visible(e, ctx), visible(i, ctx), isNull(e.held), isNull(i.held), isNotNull(ec.amountChf), notInArray(e.id, unrated)))
      .groupBy(q`1`);
    const m = new Map(back.map((b) => [b.month, Number(b.amount)]));
    // What the figures above omit for lack of a rate, each booking in its own currency: income and
    // savings without one, the broken expenses, and what was paid back to those.
    const link = alias(reimbursements, "link");
    const left = await d
      .select({ currency: transactions.currency, amount: q<string>`sum(${transactions.amount})::bigint::text`, count: q<number>`count(*)::int` }) // own currency
      .from(transactions)
      .innerJoin(transactionsChf, eq(transactionsChf.id, transactions.id))
      .leftJoin(categories, kindOfBooking)
      .where(
        and(
          visible(transactions, ctx),
          counted(transactions),
          or(
            and(
              isNull(transactionsChf.amountChf),
              notInArray(transactions.id, visibleIncomeIds(d, ctx)),
              or(and(eq(categories.kind, "income"), gt(transactions.amount, 0n)), eq(categories.kind, "savings")),
            ),
            inArray(transactions.id, broken),
            inArray(transactions.id, d.select({ id: link.incomeId }).from(link).where(and(visible(link, ctx), inArray(link.expenseId, broken)))),
          ),
        ),
      )
      .groupBy(transactions.currency)
      .orderBy(transactions.currency);
    return c.json({ months: rows.map((r) => ({ ...r, spending: String(Number(r.spending ?? 0) - (m.get(r.month) ?? 0)) })), unconverted: left });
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
