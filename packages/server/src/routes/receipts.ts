import { bigintsToStrings, CATEGORIES, isCurrency, jobs, orm, schema, type ReceiptItem } from "@finance/core";
import { Hono, type Context } from "hono";
import type { Env } from "../identity";
import { mayProcess, type ProviderInfo } from "../llm";
import { lockReparse } from "../keep-user-data";
import { MAX_ITEMS, parseState, plausibleDate, READABLE_MIMES } from "../receipts";
import { categoriesOf, ctxOf, dbOf, txOf, visible, lockJobs } from "../scope";

const { and, desc, eq, isNull, ne, or, sql: q } = orm;
const { categories, files, jobs: jobsTable, receipts, transactions } = schema;

const EXPENSE = new Set(CATEGORIES.filter((c) => c.kind === "expense").map((c) => c.id));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Card bookings can be dated days after the purchase. */
const DAYS_BEFORE = 1;
const DAYS_AFTER = 7;

export interface Split {
  transactionId: string;
  total: number;
  items: ReceiptItem[];
  /** The purchase date as the person has it; undefined keeps what was read. */
  date?: string | null;
}

/** A person's split as sent, or the code that says why it is refused. All amounts are integer Rappen. */
export function parseSplit(b: unknown): Split | "invalid" | "items_sum" {
  const o = b as Partial<Split> | null;
  if (!o || typeof o.transactionId !== "string" || !UUID.test(o.transactionId) || !Number.isSafeInteger(o.total) || o.total! <= 0) return "invalid";
  if (!Array.isArray(o.items) || !o.items.length || o.items.length > MAX_ITEMS) return "invalid";
  const items: ReceiptItem[] = [];
  let sum = 0;
  for (const i of o.items as Partial<ReceiptItem>[]) {
    if (!i || typeof i.name !== "string" || !Number.isSafeInteger(i.amount)) return "invalid";
    if (i.categoryId !== null && (typeof i.categoryId !== "string" || !EXPENSE.has(i.categoryId))) return "invalid";
    items.push({ name: i.name.replaceAll("\u0000", "").slice(0, 200), amount: i.amount!, categoryId: i.categoryId });
    sum += i.amount!;
  }
  if (sum !== o.total) return "items_sum";
  const date = o.date === undefined ? undefined : o.date ? plausibleDate(o.date) : null;
  if (o.date && !date) return "invalid";
  return { transactionId: o.transactionId, total: o.total!, items, date };
}

/**
 * Receipt photos (issue #23): ask for one to be read, review the result, apply it to a booking as a
 * split of its spending, or take that back. Nothing here creates or changes a booking.
 */
export function receiptRoutes(provider: ProviderInfo | null = null) {
  const app = new Hono<Env>();
  const refuse = (c: Context<Env>, status: 400 | 404 | 409, code: string) => c.json({ error: code, code }, status);

  async function receiptFile(c: Context<Env>) {
    const id = c.req.param("id")!;
    if (!UUID.test(id)) return undefined;
    const [f] = await dbOf(c)
      .select({ id: files.id, mime: files.mime, privateTo: files.privateTo, uploadedBy: files.uploadedBy })
      .from(files)
      .where(and(eq(files.id, id), eq(files.kind, "receipt"), visible(files, ctxOf(c))));
    return f;
  }
  /** The file's receipt, locked for this request. */
  const locked = async (c: Context<Env>, fileId: string) =>
    (await dbOf(c).select().from(receipts).where(and(eq(receipts.fileId, fileId), visible(receipts, ctxOf(c)))).for("update"))[0];
  /**
   * The same for removing a split: not while a parse of the household replaces bookings, which would
   * undo it. That lock is taken first, as the parse does.
   */
  const toChange = async (c: Context<Env>, fileId: string) => {
    await lockReparse(dbOf(c), ctxOf(c).householdId);
    return locked(c, fileId);
  };
  const jobsOf = (c: Context<Env>, fileId: string) => and(visible(jobsTable, ctxOf(c)), eq(jobsTable.kind, "receipt"), q`${jobsTable.payload}->>'fileId' = ${fileId}`);

  app.get("/files/:id/receipt", async (c) => {
    const file = await receiptFile(c);
    if (!file) return refuse(c, 404, "not_found");
    const d = dbOf(c);
    const ctx = ctxOf(c);
    const [receipt] = await d.select().from(receipts).where(and(eq(receipts.fileId, file.id), visible(receipts, ctx)));
    const [job] = await d.select({ status: jobsTable.status }).from(jobsTable).where(jobsOf(c, file.id)).orderBy(desc(jobsTable.id)).limit(1);
    let state;
    const canRead = !provider?.visionModel
      ? "not_configured"
      : !READABLE_MIMES.includes(file.mime)
        ? "unsupported"
        : (state = await parseState(d, ctx.householdId, file.id)) !== "done"
          ? state === "failed" ? "parse_failed" : "not_parsed"
          : !(await mayProcess(txOf(c), ctx.householdId, file.id))
            ? "not_allowed"
            : "yes";

    // Bookings this could be: in the receipt's currency, the same amount to the Rappen, spending, not split yet. `total` and `date` preview corrected ones.
    const asked = Number(c.req.query("total"));
    const total = Number.isSafeInteger(asked) && asked > 0 ? BigInt(asked) : receipt?.total;
    const bought = q`coalesce(${transactions.purchaseDate}, ${transactions.bookingDate})`;
    const date = c.req.query("date");
    const day = date === undefined ? receipt?.receiptDate : plausibleDate(date);
    const candidates =
      receipt && total
        ? await d
            .select({
              id: transactions.id,
              booking_date: transactions.bookingDate,
              amount: transactions.amount,
              currency: transactions.currency,
              counterparty: transactions.counterparty,
              text: transactions.text,
              private: q<boolean>`${transactions.privateTo} is not null`,
            })
            .from(transactions)
            .leftJoin(categories, and(eq(categories.id, transactions.categoryId), categoriesOf(ctx.householdId)))
            .where(
              and(
                visible(transactions, ctx),
                isNull(transactions.held),
                eq(transactions.currency, receipt.currency),
                q`${transactions.amount} = ${String(-total)}::bigint`,
                or(isNull(categories.kind), eq(categories.kind, "expense")),
                day ? q`${bought} between ${day}::date - ${DAYS_BEFORE}::int and ${day}::date + ${DAYS_AFTER}::int` : undefined,
                q`not exists (select 1 from ${receipts} where ${receipts.transactionId} = ${transactions.id} and ${receipts.status} = 'applied' and ${receipts.fileId} <> ${file.id})`,
              ),
            )
            .orderBy(desc(transactions.bookingDate))
            .limit(20)
        : [];
    return c.json(
      bigintsToStrings({
        receipt: receipt
          ? { private: receipt.privateTo !== null, status: receipt.status, transactionId: receipt.transactionId, merchant: receipt.merchant, date: receipt.receiptDate, currency: receipt.currency, total: receipt.total, items: receipt.items, model: receipt.model }
          : null,
        job: job?.status ?? null,
        canRead,
        candidates,
      }),
    );
  });

  app.post("/files/:id/receipt/read", async (c) => {
    const file = await receiptFile(c);
    if (!file) return refuse(c, 404, "not_found");
    const { householdId } = ctxOf(c);
    if (!provider?.visionModel) return refuse(c, 409, "not_configured");
    if (!READABLE_MIMES.includes(file.mime)) return refuse(c, 409, "unsupported");
    const state = await parseState(dbOf(c), householdId, file.id);
    if (state !== "done") return refuse(c, 409, state === "failed" ? "parse_failed" : "not_parsed");
    // The worker asks again before it claims and before it sends; this only avoids queueing in vain.
    if (!(await mayProcess(txOf(c), householdId, file.id))) return refuse(c, 409, "not_allowed");
    if ((await locked(c, file.id))?.status === "applied") return refuse(c, 409, "applied");
    await lockJobs(txOf(c), householdId);
    const [busy] = await dbOf(c)
      .select({ id: jobsTable.id })
      .from(jobsTable)
      .where(and(jobsOf(c, file.id), q`${jobsTable.status} in ('queued', 'running')`))
      .limit(1);
    if (!busy) await jobs.enqueue(txOf(c), "receipt", { fileId: file.id }, "llm", householdId);
    return c.json({ queued: true });
  });

  app.put("/files/:id/receipt/split", async (c) => {
    const split = parseSplit(await c.req.json().catch(() => null));
    if (typeof split === "string") return refuse(c, 400, split);
    const file = await receiptFile(c);
    if (!file) return refuse(c, 404, "not_found");
    const d = dbOf(c);
    const ctx = ctxOf(c);
    await lockReparse(d, ctx.householdId);
    // The booking stays locked until the split is written, so its privacy cannot change in between. It
    // is taken before the receipt, the order a privacy change of its account takes them in.
    const [t] = await d
      .select({ amount: transactions.amount, currency: transactions.currency, privateTo: transactions.privateTo, category: transactions.categoryId, account: transactions.accountId })
      .from(transactions)
      .where(and(eq(transactions.id, split.transactionId), visible(transactions, ctx)))
      .for("update");
    const receipt = await locked(c, file.id);
    if (!t || !receipt) return refuse(c, 404, "not_found");
    // The file's privacy as it is now that nothing can move it.
    const [now] = await d.select({ privateTo: files.privateTo }).from(files).where(and(eq(files.id, file.id), visible(files, ctx)));
    if (!now) return refuse(c, 404, "not_found");
    if (!isCurrency(receipt.currency) || t.currency !== receipt.currency) return refuse(c, 409, "currency");
    if (t.amount !== BigInt(-split.total)) return refuse(c, 409, "amount");
    const [kind] = t.category ? await d.select({ kind: categories.kind }).from(categories).where(and(eq(categories.id, t.category), categoriesOf(ctx.householdId))) : [];
    if (kind && kind.kind !== "expense") return refuse(c, 409, "not_spending");
    // A split is as private as its booking, so the receipt and its photo follow it: a shared one of my
    // own upload to my private booking, and a private one of mine back to a shared booking.
    const follows = receipt.privateTo === null ? now.privateTo === null && file.uploadedBy === ctx.userId : receipt.privateTo === ctx.userId && t.privateTo === null;
    if (t.privateTo !== receipt.privateTo && !follows) return refuse(c, 409, "privacy");
    const [taken] = await d
      .select({ id: receipts.id })
      .from(receipts)
      .where(and(visible(receipts, ctx), eq(receipts.transactionId, split.transactionId), eq(receipts.status, "applied"), ne(receipts.id, receipt.id)));
    if (taken) return refuse(c, 409, "taken");
    if (t.privateTo !== receipt.privateTo) await d.update(files).set({ privateTo: t.privateTo, sharing: null }).where(and(eq(files.id, file.id), visible(files, ctx)));
    await d
      .update(receipts)
      .set({ status: "applied", transactionId: split.transactionId, accountId: t.account, total: BigInt(split.total), items: split.items, privateTo: t.privateTo, receiptDate: split.date, updatedAt: q`clock_timestamp()` })
      .where(and(eq(receipts.id, receipt.id), visible(receipts, ctx)));
    return c.json({ ok: true });
  });

  app.delete("/files/:id/receipt/split", async (c) => {
    const file = await receiptFile(c);
    const receipt = file && (await toChange(c, file.id));
    if (!receipt) return refuse(c, 404, "not_found");
    await dbOf(c)
      .update(receipts)
      .set({ status: "review", transactionId: null, accountId: null, updatedAt: q`clock_timestamp()` })
      .where(and(eq(receipts.id, receipt.id), visible(receipts, ctxOf(c))));
    return c.json({ ok: true });
  });

  return app;
}
