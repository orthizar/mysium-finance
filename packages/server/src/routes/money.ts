import { alias, bigintsToStrings, CATEGORIES, computeAggregates, EXPORT_DEPOT, jobs, merchantKey, orm, schema, VALID, type Db, } from "@finance/core";
import { Hono, type Context } from "hono";
import { DEPOT_NUMBER, depotId, depotLabels, depotLists, resolveFees, totalFees } from "../fee-key";
import { countedOnce } from "../crypto-export";
import { forgetHeld } from "../keep-user-data";
import { bookingCounts } from "./booking-counts";
import { insightsWindow, lastCompleteMonth, toMonthCategories } from "./insights-rows";
import { inFrancs } from "../balances";
import { unconvertedOf } from "../unconverted";
import { categoriesOf, counted, ctxOf, dbOf, netsSpending, txOf, visible, visibleIncomeIds, type Ctx } from "../scope";
import { sourcesOf } from "./events";

const { and, count, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, notInArray, or, sql: q } = orm;
const { budgets, categories, fees, feesChf, files, goals, receiptParts, receipts, reimbursements, rules, settings, statements, transactions, transactionsChf } = schema;

import type { Env } from "../identity";

/** A `date` column as postgres.js returned it before Drizzle: a `Date` at UTC midnight (JSON: an ISO timestamp). */
const asDate = (s: string | null): Date | null => (s === null ? null : new Date(s));

/**
 * The `net` CTE shared by /spending and /insights, in francs (RFC 0012): reimbursement income rows are
 * dropped and netted against their expenses, for what the caller may see and the months `from` to
 * `to` (`YYYY-MM`). Uncategorised money in is dropped too (`netsSpending`).
 * A payback the caller may not see (a private income) nets nothing: the aggregate must not carry it.
 * A booking split by a receipt appears once per category, the parts adding up to its net amount to
 * the Rappen (rounded cumulatively): count bookings with `count(distinct id)`.
 * `amount` is null where the expense or one of its paybacks has no rate: the whole group is then in
 * no total, and `missingParts` says what was left out.
 */
function netSpending(d: Db, ctx: Ctx, from: string, to: string) {
  const t = alias(transactions, "t");
  const i = alias(transactions, "i");
  const tc = alias(transactionsChf, "tc");
  const ic = alias(transactionsChf, "ic");
  const paidBack = d
    .select({ amount: q<string>`case when bool_or(${ic.amountChf} is null) then null else sum(${ic.amountChf}) end` })
    .from(reimbursements)
    .innerJoin(i, eq(i.id, reimbursements.incomeId))
    .innerJoin(ic, eq(ic.id, i.id))
    .where(and(eq(reimbursements.expenseId, t.id), visible(reimbursements, ctx), visible(i, ctx), counted(i)))
    // No row without a payback, so that "none" and "one without a rate" stay apart.
    .groupBy(reimbursements.expenseId);
  const incomeIds = visibleIncomeIds(d, ctx);
  const net = q`case when exists (${paidBack}) then ${tc.amountChf} + (${paidBack}) else ${tc.amountChf} end`;
  const p = receiptParts;
  const share = (upTo: typeof p.upto | typeof p.before) => q`round((${net}) * ${upTo}::numeric / ${p.total})`;
  return d.$with("net").as(
    d
      .select({
        id: t.id,
        booking_date: t.bookingDate,
        category_id: q<string | null>`coalesce(${p.categoryId}, ${t.categoryId})`.as("category_id"),
        merchant: t.merchant,
        // RFC 0010: on no statement yet.
        unconfirmed: q<boolean>`${t.fileId} is null`.as("unconfirmed"),
        booked: q<string>`${t.amount}`.as("booked"),
        amount: q<string | null>`case when ${p.total} is null then ${net} else ${share(p.upto)} - ${share(p.before)} end`.as("amount"),
        // The receipt's split, to apportion what is left out the same way.
        upto: q<string | null>`${p.upto}`.as("upto"),
        before: q<string | null>`${p.before}`.as("before"),
        total: q<string | null>`${p.total}`.as("total"),
      })
      .from(t)
      .innerJoin(tc, eq(tc.id, t.id))
      .leftJoin(p, eq(p.transactionId, t.id))
      .where(and(visible(t, ctx), counted(t), notInArray(t.id, incomeIds), netsSpending(t), q`to_char(${t.bookingDate}, 'YYYY-MM') between ${from} and ${to}`)),
  );
}

/** The month and category of what `net` could not convert, each booking of a netted group in its own currency. */
function missingParts(d: Db, ctx: Ctx, net: ReturnType<typeof netSpending>) {
  const m = alias(transactions, "m");
  const paybacks = d.select({ id: reimbursements.incomeId }).from(reimbursements).where(and(eq(reimbursements.expenseId, net.id), visible(reimbursements, ctx)));
  const part = (upTo: typeof net.upto | typeof net.before) => q`round(${m.amount} * ${upTo}::numeric / ${net.total})`;
  return d
    .with(net)
    .select({
      month: q<string>`to_char(${net.booking_date}, 'YYYY-MM')`,
      category: q<string>`coalesce(${net.category_id}, 'other.uncategorised')`,
      currency: m.currency,
      amount: q<string>`sum(case when ${net.total} is null then ${m.amount} else ${part(net.upto)} - ${part(net.before)} end)::bigint::text`, // own currency
      // A booking a receipt splits is in several categories and counted in its first, so that adding the
      // entries up counts it once.
      count: q<number>`(count(distinct ${m.id}) filter (where ${net.total} is null or ${net.before} = 0))::int`,
    })
    .from(net)
    .innerJoin(m, and(visible(m, ctx), counted(m), or(eq(m.id, net.id), inArray(m.id, paybacks))))
    .where(isNull(net.amount))
    .groupBy(q`1`, q`2`, q`3`)
    .orderBy(q`1`, q`2`, q`3`);
}

const kindOf = new Map(CATEGORIES.map((c) => [c.id, c.kind]));

const SAVINGS_GOAL = "savings_goal";

/** Categories, rules, the review inbox, budgets, goals, reimbursements and the spending views. */
export function money() {
  const app = new Hono<Env>();
  const recategorise = (c: Context<Env>) => jobs.enqueue(txOf(c), "categorise", { householdId: c.get("householdId") }, "cpu", c.get("householdId"));
  const uncategorised = or(eq(transactions.categoryId, "other.uncategorised"), isNull(transactions.categoryId));

  app.get("/categories", (c) => c.json({ categories: CATEGORIES }));

  app.get("/review", async (c) => {
    const d = dbOf(c);
    const ctx = ctxOf(c);
    const rows = await d
      .select({
        id: transactions.id,
        booking_date: transactions.bookingDate,
        amount: transactions.amount,
        currency: transactions.currency,
        amount_chf: transactionsChf.amountChf,
        text: transactions.text,
        counterparty: transactions.counterparty,
        merchant: transactions.merchant,
        category_hint: transactions.categoryHint,
        category_id: transactions.categoryId,
        category_source: transactions.categorySource,
        category_confidence: transactions.categoryConfidence,
        private: q<boolean>`${transactions.privateTo} is not null`,
      })
      .from(transactions)
      .innerJoin(transactionsChf, eq(transactionsChf.id, transactions.id))
      .where(and(visible(transactions, ctx), uncategorised))
      .orderBy(desc(transactions.bookingDate))
      .limit(200);
    const [{ n }] = await d.select({ n: count() }).from(transactions).where(and(visible(transactions, ctx), uncategorised));
    const [ev] = await d.select({ value: settings.value }).from(settings).where(and(visible(settings, ctx), isNull(settings.userId), eq(settings.key, "classifier_eval")));
    return c.json({ transactions: bigintsToStrings(rows.map((r) => ({ ...r, booking_date: asDate(r.booking_date) }))), total: n, evaluation: ev?.value ?? null });
  });

  /** Set a booking's category; `similar: true` also creates a merchant rule and re-runs the rest. */
  app.post("/transactions/:id/category", async (c) => {
    const d = dbOf(c);
    const { category, similar } = await c.req.json<{ category: string; similar?: boolean }>();
    if (!VALID.has(category)) return c.json({ error: "unknown category" }, 400);
    const ctx = ctxOf(c);
    const [t] = await d
      .update(transactions)
      .set({ categoryId: category, categorySource: "user", categoryConfidence: 1 })
      .where(and(eq(transactions.id, c.req.param("id")), visible(transactions, ctx)))
      .returning({ counterparty: transactions.counterparty, merchant: transactions.merchant, privateTo: transactions.privateTo });
    if (!t) return c.json({ error: "not found" }, 404);
    await forgetHeld(d, ctx, c.req.param("id"), "booking");
    // A private booking is recategorised alone: a household-wide rule would publish its merchant to the household.
    if (similar && t.privateTo === null) {
      const pattern = t.merchant ?? merchantKey(String(t.counterparty ?? ""));
      if (pattern) {
        await d
          .insert(rules)
          .values({ householdId: ctx.householdId, field: "merchant", pattern, categoryId: category })
          .onConflictDoUpdate({ target: [rules.householdId, rules.field, rules.pattern], set: { categoryId: q`excluded.category_id` } });
        await recategorise(c);
      }
    }
    return c.json({ ok: true });
  });

  app.get("/rules", async (c) =>
    c.json({
      rules: await dbOf(c)
        .select({ id: rules.id, field: rules.field, pattern: rules.pattern, category_id: rules.categoryId, created_at: rules.createdAt })
        .from(rules)
        .where(visible(rules, ctxOf(c)))
        .orderBy(desc(rules.createdAt)),
    }),
  );
  app.delete("/rules/:id", async (c) => {
    const d = dbOf(c);
    const ctx = ctxOf(c);
    await d.delete(rules).where(and(eq(rules.id, c.req.param("id")), visible(rules, ctx)));
    await recategorise(c);
    return c.json({ ok: true });
  });

  /** Spending per category for a month range; transfers and savings are reported apart. */
  app.get("/spending", async (c) => {
    const d = dbOf(c);
    const from = c.req.query("from") ?? new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 7);
    const to = c.req.query("to") ?? new Date().toISOString().slice(0, 7);
    const ctx = ctxOf(c);
    const net = netSpending(d, ctx, from, to);
    const rows = await d
      .with(net)
      .select({
        month: q<string>`to_char(date_trunc('month', ${net.booking_date}), 'YYYY-MM')`,
        category: q<string>`coalesce(${net.category_id}, 'other.uncategorised')`,
        amount: q<string>`sum(${net.amount})::bigint`,
        unconfirmed: q<string>`coalesce(sum(${net.amount}) filter (where ${net.unconfirmed}), 0)::bigint`,
        n: q<number>`count(distinct ${net.id})::int`,
      })
      .from(net)
      .where(isNotNull(net.amount))
      .groupBy(q`1`, q`2`)
      .orderBy(q`1`, q`2`);
    const missing = await missingParts(d, ctx, net);
    // The same netted rows as the categories. A merchant can still exceed its category: another
    // merchant's refund lowers the category, and is no merchant money went to.
    const merchantCategory = q<string>`coalesce(${net.category_id}, 'other.uncategorised')`;
    const merchants = await d
      .with(net)
      .select({
        merchant: net.merchant,
        category: merchantCategory,
        spent: q<string>`-sum(${net.amount})::bigint`,
        // Bookings that paid: a refund is not a visit.
        n: q<number>`count(distinct ${net.id}) filter (where ${net.booked} < 0)::int`,
      })
      .from(net)
      .innerJoin(categories, and(eq(categories.id, merchantCategory), categoriesOf(ctx.householdId)))
      .where(eq(categories.kind, "expense"))
      .groupBy(net.merchant, merchantCategory)
      // What came back in full is not a merchant money went to.
      .having(q`sum(${net.amount}) < 0`)
      .orderBy(q`3 desc`, net.merchant, merchantCategory)
      .limit(25);
    // `unconfirmed` is only there when some of the amount is on no statement yet.
    return c.json({ from, to, rows: bigintsToStrings(rows.map(({ unconfirmed, ...r }) => (BigInt(unconfirmed) ? { ...r, unconfirmed } : r))), merchants: bigintsToStrings(merchants), missing, unconverted: unconvertedOf(missing) });
  });

  const feeRowsOf = (c: Context<Env>) =>
    dbOf(c)
      .select({
        id: fees.id,
        date: q<string>`${fees.feeDate}::text`,
        kind: fees.kind,
        isin: fees.isin,
        account: fees.account,
        // A printed depot wins; else the one a member chose (kept on the file, so it outlives the row).
        assigned: q<string | null>`case when ${fees.account} is null then ${files.feeDepots} ->> ${fees.dedupeKey} end`,
        // In the trade's own currency; `amountChf` at the day's rate (RFC 0012), null without one.
        amount: q<string>`${fees.amount}::text`,
        currency: fees.currency,
        amountChf: q<string | null>`${feesChf.amountChf}::text`,
        private: q<boolean>`${fees.privateTo} is not null`,
        dedupeKey: fees.dedupeKey,
        fileId: fees.fileId,
        uploadedAt: files.uploadedAt,
      })
      .from(fees)
      .innerJoin(feesChf, eq(feesChf.id, fees.id))
      .leftJoin(files, and(eq(files.id, fees.fileId), visible(files, ctxOf(c))))
      .where(visible(fees, ctxOf(c)))
      .orderBy(desc(fees.feeDate), fees.dedupeKey);

  /**
   * What investments cost. Reporting detail from fund documents; never added to bookings.
   * `fees`: totals per year and kind, in francs. `items`: every fee; one with `countedUnder` was
   * assigned to a depot that already has it and is in no total. Each `amount` is in hundredths of
   * `currency`, `amountChf` in Rappen (null without a rate: then in no total, but in `unconverted`).
   * `depots`: the depot numbers the caller can see; `sharedDepots`: those to offer for a shared fee.
   */
  app.get("/fees", async (c) => {
    const all = await feeRowsOf(c);
    // A crypto export's overlapping files each hold their rows: each fee counts once.
    const exported = (r: (typeof all)[number]) => r.account === EXPORT_DEPOT;
    const once = new Set(countedOnce(all.filter(exported).map((r) => ({ ...r, uploadedAt: r.uploadedAt! }))).map((r) => r.id));
    const rows = resolveFees(all.filter((r) => !exported(r) || once.has(r.id)));
    const items = rows.map(({ dedupeKey: _, fileId: __, uploadedAt: ___, ...r }) => r);
    const counted = rows.filter((r) => r.countedUnder === null);
    const rated = counted.flatMap((r) => (r.amountChf === null ? [] : [{ date: r.date, kind: r.kind as "commission", amount: r.amountChf }]));
    const unconverted = unconvertedOf(counted.filter((r) => r.amountChf === null).map((r) => ({ currency: r.currency, amount: r.amount, count: 1 })));
    return c.json({ fees: totalFees(rated), unconverted, items, ...depotLists(rows) });
  });

  /** Assign a depot to a fee whose document prints none (`account: null` removes the assignment). */
  app.put("/fees/:id/account", async (c) => {
    const body = await c.req.json<{ account?: unknown }>().catch(() => null);
    const account = typeof body?.account === "string" ? body.account.trim() : body?.account;
    if (account !== null && typeof account !== "string") return c.json({ error: "account must be a string or null", code: "invalid_depot" }, 400);
    const rows = await feeRowsOf(c);
    const row = rows.find((r) => r.id === c.req.param("id"));
    if (!row) return c.json({ error: "not found" }, 404);
    if (row.account !== null) return c.json({ error: "the document states the depot", code: "printed_depot" }, 409);
    // Spelled like the depot already known, never taking a private spelling into a shared fee.
    const known = account === null ? undefined : depotLabels(row.private ? rows : rows.filter((r) => !r.private)).get(depotId(account));
    if (account !== null && !known && !DEPOT_NUMBER.test(account)) return c.json({ error: "not a depot number", code: "invalid_depot" }, 400);
    const depots =
      account === null
        ? q`${files.feeDepots} - ${row.dedupeKey}::text`
        : q`${files.feeDepots} || jsonb_build_object(${row.dedupeKey}::text, ${known ?? account}::text)`;
    await dbOf(c).update(files).set({ feeDepots: depots }).where(and(eq(files.id, row.fileId), visible(files, ctxOf(c))));
    return c.json({ ok: true });
  });

  /**
   * Computed aggregates and fixed-text facts for one month: all an insight writer may see.
   * `month` defaults to the last complete month, so a half-finished current month is never
   * compared with full ones. Pass `month=YYYY-MM` to look at another (including the current) month.
   */
  app.get("/insights", async (c) => {
    const d = dbOf(c);
    const month = c.req.query("month") ?? lastCompleteMonth(new Date());
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return c.json({ error: "month must be YYYY-MM" }, 400);
    const ctx = ctxOf(c);
    const net = netSpending(d, ctx, insightsWindow(month), month);
    const rows = await d
      .with(net)
      .select({
        month: q<string>`to_char(${net.booking_date}, 'YYYY-MM')`,
        category: q<string>`coalesce(${net.category_id}, 'other.uncategorised')`,
        amount: q<string>`sum(${net.amount})::bigint`,
      })
      .from(net)
      .where(isNotNull(net.amount))
      .groupBy(q`1`, q`2`);
    // Left out of the month and of the months it is compared with; the facts are still given.
    const missing = (await missingParts(d, ctx, net)).filter((m) => kindOf.get(m.category) === "expense" || kindOf.get(m.category) === "income");
    return c.json({ ...computeAggregates(toMonthCategories(rows), month), missing, unconverted: unconvertedOf(missing) });
  });

  /** The share of income the household aims to keep, in whole percent; `null` when none is stated. */
  app.get("/savings-goal", async (c) => {
    const [row] = await dbOf(c).select({ value: settings.value }).from(settings).where(and(visible(settings, ctxOf(c)), isNull(settings.userId), eq(settings.key, SAVINGS_GOAL)));
    return c.json({ percent: typeof row?.value === "number" ? row.value : null });
  });
  app.put("/savings-goal", async (c) => {
    const d = dbOf(c);
    const ctx = ctxOf(c);
    const percent = (await c.req.json<{ percent?: unknown }>().catch(() => null))?.percent;
    if (percent === null) await d.delete(settings).where(and(visible(settings, ctx), isNull(settings.userId), eq(settings.key, SAVINGS_GOAL)));
    else if (typeof percent === "number" && Number.isInteger(percent) && percent >= 1 && percent <= 100)
      await d
        .insert(settings)
        .values({ householdId: ctx.householdId, key: SAVINGS_GOAL, value: percent })
        .onConflictDoUpdate({ target: [settings.householdId, settings.key], targetWhere: isNull(settings.userId), set: { value: q`excluded.value` } });
    else return c.json({ error: "percent must be a whole number from 1 to 100, or null", code: "invalid_goal" }, 400);
    return c.json({ ok: true });
  });

  /**
   * Closing balances of the bank accounts (not cards: theirs are debts), one per reconciled statement,
   * in the account's currency and in francs at its closing day's rate (null without one). `account` is
   * an opaque id; `accounts` says what each one is, to name it.
   */
  app.get("/balances", async (c) => {
    const ctx = ctxOf(c);
    const rows = await dbOf(c)
      .select({
        account: statements.accountId,
        period_end: q<string>`${statements.periodEnd}::text`,
        closing: q<string>`${statements.closing}::text`,
        currency: schema.accounts.currency,
        privateTo: schema.accounts.privateTo,
        number: schema.accounts.number,
        name: schema.accounts.name,
      })
      .from(statements)
      .innerJoin(schema.accounts, and(eq(schema.accounts.id, statements.accountId), visible(schema.accounts, ctx)))
      .where(and(visible(statements, ctx), eq(schema.accounts.kind, "account"), eq(statements.reconciled, true), isNotNull(statements.periodEnd)))
      .orderBy(statements.periodEnd);
    const chf = await inFrancs(txOf(c), ctx.householdId, rows.map((r) => ({ currency: r.currency, day: r.period_end, privateTo: r.privateTo, balance: BigInt(r.closing) })));
    const accounts = new Map(rows.map((r) => [r.account, { id: r.account, number: r.number, name: r.name, currency: r.currency }]));
    return c.json({
      balances: rows.map((r, i) => ({ account: r.account, period_end: r.period_end, closing: r.closing, chf: chf[i] === null ? null : String(chf[i]) })),
      accounts: [...accounts.values()],
    });
  });

  /** How many bookings the figures of `month` rest on (`bookingCounts`). */
  app.get("/booking-counts", async (c) => {
    const month = c.req.query("month") ?? "";
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return c.json({ error: "month must be YYYY-MM" }, 400);
    const d = dbOf(c);
    const net = netSpending(d, ctxOf(c), month, month);
    const rows = await d
      .with(net)
      .select({ id: net.id, category: q<string>`coalesce(${net.category_id}, 'other.uncategorised')` })
      .from(net)
      // The figures rest on what could be converted.
      .where(isNotNull(net.amount));
    return c.json(bookingCounts(rows));
  });

  app.get("/budgets", async (c) =>
    c.json({ budgets: bigintsToStrings(await dbOf(c).select({ category_id: budgets.categoryId, monthly_limit: budgets.monthlyLimit }).from(budgets).where(visible(budgets, ctxOf(c)))) }),
  );
  app.put("/budgets/:category", async (c) => {
    const d = dbOf(c);
    const { limit } = await c.req.json<{ limit: number | null }>();
    const cat = c.req.param("category");
    const ctx = ctxOf(c);
    if (!VALID.has(cat)) return c.json({ error: "unknown category" }, 400);
    if (!limit) await d.delete(budgets).where(and(visible(budgets, ctx), eq(budgets.categoryId, cat)));
    else
      await d
        .insert(budgets)
        .values({ householdId: ctx.householdId, categoryId: cat, monthlyLimit: BigInt(Math.round(limit)) })
        .onConflictDoUpdate({ target: [budgets.householdId, budgets.categoryId], set: { monthlyLimit: q`excluded.monthly_limit` } });
    return c.json({ ok: true });
  });

  app.get("/goals", async (c) => {
    const d = dbOf(c);
    const rows = await d
      .select({ id: goals.id, name: goals.name, target: goals.target, saved: goals.saved, due: goals.due })
      .from(goals)
      .where(visible(goals, ctxOf(c)))
      .orderBy(goals.createdAt);
    return c.json({ goals: bigintsToStrings(rows.map((r) => ({ ...r, due: asDate(r.due) }))) });
  });
  app.post("/goals", async (c) => {
    const d = dbOf(c);
    const g = await c.req.json<{ name: string; target: number; saved?: number; due?: string }>();
    if (!g.name || !(g.target > 0)) return c.json({ error: "name and target required" }, 400);
    await d.insert(goals).values({ householdId: c.get("householdId"), name: g.name.slice(0, 80), target: BigInt(Math.round(g.target)), saved: BigInt(Math.round(g.saved ?? 0)), due: g.due ?? null });
    return c.json({ ok: true });
  });
  app.patch("/goals/:id", async (c) => {
    const d = dbOf(c);
    const g = await c.req.json<{ saved: number }>();
    await d.update(goals).set({ saved: BigInt(Math.round(g.saved)) }).where(and(eq(goals.id, c.req.param("id")), visible(goals, ctxOf(c))));
    return c.json({ ok: true });
  });
  app.delete("/goals/:id", async (c) => {
    const d = dbOf(c);
    await d.delete(goals).where(and(eq(goals.id, c.req.param("id")), visible(goals, ctxOf(c))));
    return c.json({ ok: true });
  });

  /** One booking with its reimbursement links and candidate paybacks (money in within 60 days). */
  app.get("/transactions/:id", async (c) => {
    const d = dbOf(c);
    const ctx = ctxOf(c);
    const [row] = await d
      .select({ t: transactions, account_kind: schema.accounts.kind, amountChf: transactionsChf.amountChf })
      .from(transactions)
      .innerJoin(transactionsChf, eq(transactionsChf.id, transactions.id))
      .innerJoin(schema.accounts, and(eq(schema.accounts.id, transactions.accountId), visible(schema.accounts, ctx)))
      .where(and(eq(transactions.id, c.req.param("id")), visible(transactions, ctx)));
    if (!row) return c.json({ error: "not found" }, 404);
    const r = row.t;
    // The booking as `select t.*` returned it: snake_case columns, `date` columns as `Date`.
    const t = {
      id: r.id,
      account_id: r.accountId,
      file_id: r.fileId,
      booking_date: asDate(r.bookingDate),
      value_date: asDate(r.valueDate),
      purchase_date: asDate(r.purchaseDate),
      amount: r.amount,
      currency: r.currency,
      amount_chf: row.amountChf,
      text: r.text,
      details: r.details,
      counterparty: r.counterparty,
      category_hint: r.categoryHint,
      fx: r.fx,
      boxes: r.boxes,
      dedupe_key: r.dedupeKey,
      merchant: r.merchant,
      private: r.privateTo !== null,
      category_id: r.categoryId,
      category_source: r.categorySource,
      category_confidence: r.categoryConfidence,
      account_kind: row.account_kind,
      held: r.held,
      unconfirmed: r.fileId === null,
    };
    const i = alias(transactions, "i");
    const ic = alias(transactionsChf, "ic");
    const linked = await d
      .select({ id: i.id, booking_date: i.bookingDate, amount: i.amount, currency: i.currency, amount_chf: ic.amountChf, counterparty: i.counterparty })
      .from(reimbursements)
      .innerJoin(i, eq(i.id, reimbursements.incomeId))
      .innerJoin(ic, eq(ic.id, i.id))
      .where(and(eq(reimbursements.expenseId, r.id), visible(reimbursements, ctx), visible(i, ctx)));
    const candidates =
      r.amount < 0n
        ? await d
            .select({ id: transactions.id, booking_date: transactions.bookingDate, amount: transactions.amount, currency: transactions.currency, amount_chf: transactionsChf.amountChf, counterparty: transactions.counterparty })
            .from(transactions)
            .innerJoin(transactionsChf, eq(transactionsChf.id, transactions.id))
            .where(
              and(
                visible(transactions, ctx),
                counted(transactions),
                gt(transactions.amount, 0n),
                // Not more than the expense: in its own currency, else both in francs.
                or(
                  and(eq(transactions.currency, r.currency), q`${transactions.amount} <= ${-r.amount}`),
                  row.amountChf === null ? undefined : and(ne(transactions.currency, r.currency), q`${transactionsChf.amountChf} <= ${-row.amountChf}`),
                ),
                q`${transactions.bookingDate} between ${r.bookingDate}::date and ${r.bookingDate}::date + 60`,
                notInArray(transactions.id, visibleIncomeIds(d, ctx)),
                q`coalesce(${transactions.categoryId}, '') not like 'transfer.%'`,
                q`coalesce(${transactions.categoryId}, '') <> 'income.salary'`,
              ),
            )
            .orderBy(transactions.bookingDate)
            .limit(30)
        : [];
    const dated = (rows: { booking_date: string }[]) => rows.map((x) => ({ ...x, booking_date: asDate(x.booking_date) }));
    // The receipt split of this booking, if the caller may see it and it counts in spending.
    const [receipt] = await d
      .select({ fileId: receipts.fileId, items: receipts.items })
      .from(receipts)
      .innerJoin(files, and(eq(files.id, receipts.fileId), visible(files, ctx)))
      .where(and(visible(receipts, ctx), eq(receipts.transactionId, r.id), eq(receipts.status, "applied"), q`exists (select 1 from ${receiptParts} where ${receiptParts.transactionId} = ${r.id})`));
    const { sources, merge } = await sourcesOf(c, r);
    // What is left of the cost after the paybacks: in its own currency where all are in it, else in francs.
    const share = !linked.length
      ? null
      : linked.every((l) => l.currency === r.currency)
        ? { currency: r.currency, amount: linked.reduce((a, l) => a + l.amount, r.amount) }
        : row.amountChf !== null && linked.every((l) => l.amount_chf !== null)
          ? { currency: "CHF", amount: linked.reduce((a, l) => a + l.amount_chf!, row.amountChf) }
          : null;
    return c.json(bigintsToStrings({ transaction: t, share, linked: dated(linked), candidates: dated(candidates), sources, merge: dated(merge), ...(receipt && { receipt }) }));
  });
  app.post("/transactions/:id/reimbursements", async (c) => {
    const d = dbOf(c);
    const { incomeId } = await c.req.json<{ incomeId: string }>();
    const ctx = ctxOf(c);
    const e = alias(transactions, "e");
    const i = alias(transactions, "i");
    const [ok] = await d
      .select({ one: q<number>`1` })
      .from(e)
      .innerJoin(i, q`true`)
      .where(and(eq(e.id, c.req.param("id")), eq(i.id, incomeId), visible(e, ctx), visible(i, ctx), lt(e.amount, 0n), gt(i.amount, 0n)));
    if (!ok) return c.json({ error: "invalid pair" }, 400);
    const added = await d.insert(reimbursements).values({ householdId: ctx.householdId, expenseId: c.req.param("id"), incomeId }).onConflictDoNothing({ target: reimbursements.incomeId }).returning({ id: reimbursements.id });
    if (added.length) await forgetHeld(d, ctx, incomeId, "income");
    return c.json({ ok: true });
  });
  app.delete("/reimbursements/:incomeId", async (c) => {
    const d = dbOf(c);
    const ctx = ctxOf(c);
    // Only a link whose two bookings the caller may see: a link to a private booking is not theirs to remove.
    const seen = d.select({ id: transactions.id }).from(transactions).where(visible(transactions, ctx));
    const removed = await d
      .delete(reimbursements)
      .where(and(eq(reimbursements.incomeId, c.req.param("incomeId")), visible(reimbursements, ctx), inArray(reimbursements.incomeId, seen), inArray(reimbursements.expenseId, seen)))
      .returning({ id: reimbursements.id });
    if (removed.length) await forgetHeld(d, ctx, c.req.param("incomeId"), "income");
    return c.json({ ok: true });
  });

  app.post("/recategorise", async (c) => {
    await recategorise(c);
    return c.json({ queued: true });
  });

  return app;
}
