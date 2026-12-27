// The Transactions table and the Overview's balance line (UI rework spec 5.1 and 5.2). Search,
// filters, sorting and paging happen here, so the browser only ever holds the page it shows.
import { alias, bigintsToStrings, orm, schema, UNCATEGORISED, VALID } from "@finance/core";
import { Hono, type Context } from "hono";
import type { Env } from "../identity";
import { inFrancs } from "../balances";
import { forgetHeld } from "../keep-user-data";
import { unconvertedOf } from "../unconverted";
import { categoriesOf, counted, ctxOf, dbOf, txOf, visible } from "../scope";

const { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, or, sql: q } = orm;
const { accounts, bookingSources, categories, receiptParts, statements, transactions, transactionsChf } = schema;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const SIZES = [25, 50, 100];
/** The most bookings one "select all", export of a selection or bulk change may name. */
export const MAX_IDS = 5000;

type Query = Partial<Record<string, string[]>>;
const one = (p: Query, k: string) => p[k]?.[0]?.trim() || undefined;
const wholeRappen = (s: string | undefined) => (s && /^\d{1,15}$/.test(s) ? BigInt(s) : undefined);

const categoryId = q`coalesce(${transactions.categoryId}, ${UNCATEGORISED})`;
const name = q<string>`coalesce(nullif(${transactions.counterparty}, ''), ${transactions.text})`;
const size = q`abs(${transactions.amount})`;
/** The amount filters and the sort compare francs; a booking without a rate matches no range. */
const sizeChf = q`abs(${transactionsChf.amountChf})`;

/** Everything a search word may match: what the row shows, plus its month, weekday and amount. */
const haystack = q`concat_ws(' ', ${transactions.counterparty}, ${transactions.text}, ${transactions.categoryHint}, ${categories.name}, ${accounts.name}, ${accounts.number},
  case ${accounts.kind} when 'card' then 'Card' else 'Account' end,
  to_char(${transactions.bookingDate}, 'FMMonth Mon FMDay YYYY-MM-DD DD.MM.YYYY DD.MM.YY'),
  (${size} / 100)::text || '.' || lpad((${size} % 100)::text, 2, '0'))`;

/** The filters of a request, without the household condition. */
function filters(p: Query) {
  const month = one(p, "month");
  const conds = [month && MONTH.test(month) ? q`to_char(${transactions.bookingDate}, 'YYYY-MM') = ${month}` : undefined];
  // Words must all match; ">100" and "<20" filter by size.
  for (const word of (one(p, "q") ?? "").split(/\s+/).filter(Boolean).slice(0, 10)) {
    const cmp = /^([<>]=?)(\d{1,12})(?:[.,](\d{1,2}))?$/.exec(word);
    if (cmp) {
      const v = BigInt(cmp[2]!) * 100n + BigInt((cmp[3] ?? "").padEnd(2, "0"));
      const op = cmp[1]!;
      conds.push(op === ">" ? q`${sizeChf} > ${v}` : op === ">=" ? q`${sizeChf} >= ${v}` : op === "<" ? q`${sizeChf} < ${v}` : q`${sizeChf} <= ${v}`);
    } else conds.push(q`${haystack} ilike ${`%${word.replace(/[\\%_]/g, "\\$&")}%`}`);
  }
  const dir = one(p, "dir");
  if (dir === "in") conds.push(gt(transactions.amount, 0n));
  if (dir === "out") conds.push(lt(transactions.amount, 0n));
  // A group id ("food") takes all its categories. A booking split by its receipt is found under its
  // parts' categories only, where the figures that link here counted it.
  const cats = (p.category ?? []).filter((c) => VALID.has(c));
  const among = (id: orm.SQLWrapper) => or(inArray(id, cats), inArray(q`split_part(${id}, '.', 1)`, cats));
  const part = receiptParts;
  const parts = q`select 1 from ${part} where ${part.transactionId} = ${transactions.id}`;
  if (cats.length) conds.push(or(and(q`not exists (${parts})`, among(categoryId)), q`exists (${parts} and ${among(q`${part.categoryId}`)})`));
  const accts = (p.acct ?? []).filter((a) => UUID.test(a));
  if (accts.length) conds.push(inArray(transactions.accountId, accts));
  const min = wholeRappen(one(p, "min"));
  const max = wholeRappen(one(p, "max"));
  if (min !== undefined) conds.push(q`${sizeChf} >= ${min}`);
  if (max !== undefined) conds.push(q`${sizeChf} <= ${max}`);
  return and(...conds);
}

/** The account as the table writes it: its name, else its kind and last four characters. */
const accountLabel = q`lower(coalesce(nullif(${accounts.name}, ''), case ${accounts.kind} when 'card' then 'Credit card' else 'Bank account' end || ' ' || right(regexp_replace(${accounts.number}, '\\s', '', 'g'), 4)))`;

const SORT = { date: transactions.bookingDate, name: q`lower(${name})`, category: categories.name, account: accountLabel, amount: transactionsChf.amountChf };

/** `sort=category:asc,date:desc`; newest first without it. The id makes the order total, so pages never overlap. */
function order(p: Query) {
  const keys = (one(p, "sort") ?? "")
    .split(",")
    .map((s) => s.split(":") as [keyof typeof SORT, string])
    .filter(([k]) => Object.hasOwn(SORT, k))
    .slice(0, 3);
  const by = (keys.length ? keys : [["date", "desc"] as const]).map(([k, d]) => {
    const way = d === "desc" ? desc(SORT[k]) : asc(SORT[k]);
    return k === "amount" ? q`${way} nulls last` : way;
  });
  return [...by, desc(transactions.bookingDate), asc(transactions.id)];
}

function base(c: Context<Env>) {
  const d = dbOf(c);
  const ctx = ctxOf(c);
  return {
    d,
    ctx,
    accountOn: and(eq(accounts.id, transactions.accountId), visible(accounts, ctx)),
    chfOn: eq(transactionsChf.id, transactions.id),
    categoryOn: and(eq(categories.id, categoryId), categoriesOf(ctx.householdId)),
    seen: visible(transactions, ctx),
  };
}

const columns = {
  id: transactions.id,
  booking_date: transactions.bookingDate,
  amount: transactions.amount,
  currency: transactions.currency,
  amount_chf: transactionsChf.amountChf,
  text: transactions.text,
  counterparty: transactions.counterparty,
  category_id: q<string>`${categoryId}`,
  category_name: categories.name,
  category_source: transactions.categorySource,
  account_id: transactions.accountId,
  account_kind: accounts.kind,
  account: accounts.number,
  account_name: accounts.name,
  private: q<boolean>`${transactions.privateTo} is not null`,
  held: transactions.held,
  unconfirmed: q<boolean>`${transactions.fileId} is null`,
};

const decimal = (rappen: bigint) => {
  const a = rappen < 0n ? -rappen : rappen;
  return `${rappen < 0n ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")}`;
};
/**
 * Every field is quoted, and nothing in a text can start a formula: the texts come from banks and
 * payers. Excel in a semicolon locale splits this file at ";" inside the quotes, so the guard also
 * holds after a semicolon, a tab and a line break, not only at the start.
 */
const quote = (s: string) => `"${s.replaceAll('"', '""')}"`;
const cell = (s: string) => quote(s.replace(/(^|[;\t\r\n])([\s"]*)(?=[=+\-@])/g, "$1$2'"));

async function csv(c: Context<Env>, params: Query, ids?: string[]) {
  const { d, accountOn, chfOn, categoryOn, seen } = base(c);
  const rows = await d
    .select(columns)
    .from(transactions)
    .innerJoin(accounts, accountOn)
      .innerJoin(transactionsChf, chfOn)
    .leftJoin(categories, categoryOn)
    // A spreadsheet sums the column: what is not counted is left out (RFC 0010).
    .where(and(seen, counted(transactions), ids ? inArray(transactions.id, ids) : filters(params)))
    .orderBy(...order(params));
  const lines = rows.map((r) =>
    // The amount is a number of ours, so it keeps its minus sign.
    [quote(r.booking_date), cell(r.counterparty || r.text), cell(r.text), cell(r.category_name ?? ""), cell(r.account_name || r.account), quote(decimal(r.amount)), quote(r.currency), quote(r.amount_chf === null ? "" : decimal(r.amount_chf))].join(","),
  );
  // The BOM makes spreadsheets read the umlauts as UTF-8.
  return new Response(`﻿Date,Name,Text,Category,Account,Amount,Currency,Amount CHF\r\n${lines.join("\r\n")}\r\n`, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="bookings-${rows.length}.csv"` },
  });
}

const idsOf = (v: unknown) => (Array.isArray(v) && v.length > 0 && v.length <= MAX_IDS && v.every((x) => typeof x === "string" && UUID.test(x)) ? (v as string[]) : undefined);

export function bookingRoutes() {
  const app = new Hono<Env>();

  app.get("/bookings", async (c) => {
    const p = c.req.queries();
    const { d, ctx, accountOn, chfOn, categoryOn, seen } = base(c);
    const where = and(seen, filters(p));
    const [sum] = await d
      .select({
        total: q<number>`count(*)::int`,
        in: q<string>`coalesce(sum(${transactionsChf.amountChf}) filter (where ${transactions.amount} > 0 and ${transactions.held} is null), 0)::text`,
        out: q<string>`coalesce(-sum(${transactionsChf.amountChf}) filter (where ${transactions.amount} < 0 and ${transactions.held} is null), 0)::text`,
        unconfirmed: q<string>`coalesce(-sum(${transactionsChf.amountChf}) filter (where ${transactions.amount} < 0 and ${transactions.held} is null and ${transactions.fileId} is null), 0)::text`,
      })
      .from(transactions)
      .innerJoin(accounts, accountOn)
      .innerJoin(transactionsChf, chfOn)
      .leftJoin(categories, categoryOn)
      .where(where);
    const unconverted = await d
      .select({ currency: transactions.currency, amount: q<string>`sum(${transactions.amount})::bigint::text`, count: q<number>`count(*)::int` }) // own currency
      .from(transactions)
      .innerJoin(accounts, accountOn)
      .innerJoin(transactionsChf, chfOn)
      .leftJoin(categories, categoryOn)
      .where(and(where, counted(transactions), isNull(transactionsChf.amountChf)))
      .groupBy(transactions.currency)
      .orderBy(transactions.currency);
    const perPage = SIZES.includes(Number(one(p, "size"))) ? Number(one(p, "size")) : SIZES[0]!;
    // A page past the end (the month changed, rows were recategorised) shows the last one.
    const page = Math.max(1, Math.min(Math.trunc(Number(one(p, "page"))) || 1, Math.ceil(sum!.total / perPage)));
    const rows = await d
      .select(columns)
      .from(transactions)
      .innerJoin(accounts, accountOn)
      .innerJoin(transactionsChf, chfOn)
      .leftJoin(categories, categoryOn)
      .where(where)
      .orderBy(...order(p))
      .limit(perPage)
      .offset((page - 1) * perPage);
    // The net of each shown day over all matching rows, not only the ones on this page.
    const days = [...new Set(rows.map((r) => r.booking_date))];
    const nets = days.length
      ? await d
          .select({
            day: q<string>`${transactions.bookingDate}::text`,
            // Null where nothing of the day can be converted: "0" would read as money in and out alike.
            net: q<string | null>`sum(${transactionsChf.amountChf})::text`,
            unconverted: q<boolean>`bool_or(${transactionsChf.amountChf} is null)`,
          })
          .from(transactions)
          .innerJoin(accounts, accountOn)
      .innerJoin(transactionsChf, chfOn)
          .leftJoin(categories, categoryOn)
          .where(and(where, counted(transactions), inArray(transactions.bookingDate, days)))
          .groupBy(q`1`)
      : [];
    const badges = rows.length
      ? await d
          .select({ id: bookingSources.transactionId, kinds: q<string[]>`array_agg(distinct ${bookingSources.kind})` })
          .from(bookingSources)
          .where(and(visible(bookingSources, ctx), inArray(bookingSources.transactionId, rows.map((r) => r.id))))
          .groupBy(bookingSources.transactionId)
      : [];
    const sourcesById = new Map(badges.map((b) => [b.id, b.kinds]));
    const accts = await d
      .select({ id: accounts.id, kind: accounts.kind, number: accounts.number, name: accounts.name, currency: accounts.currency })
      .from(accounts)
      .where(visible(accounts, ctx))
      .orderBy(accounts.kind, accounts.number, accounts.currency);
    return c.json({ rows: bigintsToStrings(rows.map((r) => ({ ...r, sources: sourcesById.get(r.id) ?? [] }))), ...sum!, page, size: perPage, days: Object.fromEntries(nets.map((n) => [n.day, n.net])), unconvertedDays: nets.filter((n) => n.unconverted).map((n) => n.day), unconverted, accounts: accts });
  });

  /** Every id that matches, for "select all N". */
  app.get("/bookings/ids", async (c) => {
    const { d, accountOn, chfOn, categoryOn, seen } = base(c);
    const p = c.req.queries();
    const rows = await d
      .select({ id: transactions.id })
      .from(transactions)
      .innerJoin(accounts, accountOn)
      .innerJoin(transactionsChf, chfOn)
      .leftJoin(categories, categoryOn)
      .where(and(seen, filters(p)))
      .orderBy(...order(p))
      .limit(MAX_IDS);
    return c.json({ ids: rows.map((r) => r.id) });
  });

  app.get("/bookings/export", (c) => csv(c, c.req.queries()));
  app.post("/bookings/export", async (c) => {
    const ids = idsOf((await c.req.json<{ ids?: unknown }>().catch(() => null))?.ids);
    return ids ? csv(c, {}, ids) : c.json({ error: "ids required", code: "invalid" }, 400);
  });

  /** One category for a selection. No rule is made: that stays a choice about one merchant. */
  app.post("/bookings/category", async (c) => {
    const body = await c.req.json<{ ids?: unknown; category?: unknown }>().catch(() => null);
    const ids = idsOf(body?.ids);
    const category = body?.category;
    if (!ids || typeof category !== "string" || !VALID.has(category)) return c.json({ error: "ids and category required", code: "invalid" }, 400);
    const d = dbOf(c);
    const ctx = ctxOf(c);
    const changed = await d
      .update(transactions)
      .set({ categoryId: category, categorySource: "user", categoryConfidence: 1 })
      .where(and(inArray(transactions.id, ids), visible(transactions, ctx)))
      .returning({ id: transactions.id });
    for (const { id } of changed) await forgetHeld(d, ctx, id, "booking");
    return c.json({ changed: changed.length });
  });

  /** The months that have bookings, and how many of each still need a category. */
  app.get("/bookings/months", async (c) => {
    const rows = await dbOf(c)
      .select({
        month: q<string>`to_char(${transactions.bookingDate}, 'YYYY-MM')`,
        n: q<number>`count(*)::int`,
        uncategorised: q<number>`(count(*) filter (where ${categoryId} = ${UNCATEGORISED}))::int`,
      })
      .from(transactions)
      .where(visible(transactions, ctxOf(c)))
      .groupBy(q`1`)
      .orderBy(q`1`);
    return c.json({ months: rows });
  });

  /**
   * End-of-day balance of the bank accounts in `month`, from their reconciled statements: the
   * opening balance plus that statement's bookings, in the account's own currency. A day is only
   * reported when every account with a statement in the month is covered, so the line never jumps
   * because one is missing. `left` counts the accounts with statements in other months only.
   * `days` is the total in francs, each balance at that day's rate (RFC 0012). An account without a
   * rate on any of those days is in no day of it, and is named in `unrated`. `each`: every account's
   * own balance at the last day.
   */
  app.get("/bookings/balance", async (c) => {
    const month = c.req.query("month") ?? "";
    if (!MONTH.test(month)) return c.json({ error: "month must be YYYY-MM" }, 400);
    const d = dbOf(c);
    const ctx = ctxOf(c);
    const first = `${month}-01`;
    const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const s = alias(statements, "s");
    const all = await d
      .select({ account: s.accountId, file: s.fileId, start: s.periodStart, end: s.periodEnd, opening: s.opening, closing: s.closing, currency: accounts.currency, privateTo: accounts.privateTo, number: accounts.number, name: accounts.name })
      .from(s)
      .innerJoin(accounts, and(eq(accounts.id, s.accountId), visible(accounts, ctx), eq(accounts.kind, "account")))
      .where(and(visible(s, ctx), eq(s.reconciled, true)));
    const inMonth = all.filter((x) => x.start && x.end && x.start <= last && x.end >= first);
    const ids = [...new Set(inMonth.map((x) => x.account))];
    const left = new Set(all.map((x) => x.account).filter((a) => !ids.includes(a))).size;
    if (!ids.length) return c.json({ days: [], accounts: 0, left, each: [], unrated: [], unconverted: [] });
    const from = inMonth.map((x) => x.start!).sort()[0]!;
    const rows = await d
      // A balance is in its account's own currency.
      .select({ account: transactions.accountId, file: transactions.fileId, day: q<string>`${transactions.bookingDate}::text`, amount: q<string>`sum(${transactions.amount})::text` }) // own currency
      .from(transactions)
      // Balances come from statements alone.
      .where(and(visible(transactions, ctx), isNotNull(transactions.fileId), inArray(transactions.accountId, ids), q`${transactions.bookingDate} between ${from}::date and ${last}::date`))
      .groupBy(transactions.accountId, transactions.fileId, q`3`);
    // A statement may start on the day the previous one closed (camt.053), with bookings of both on
    // it. Its own are those that take its opening to its closing: all in its period, or else, on the
    // first and last day, only those of its own file. A statement that fits neither way is not drawn.
    const ledgers = inMonth.flatMap((st) => {
      const period = rows.filter((r) => r.account === st.account && r.day >= st.start! && r.day <= st.end!);
      const own = period.filter((r) => (r.day !== st.start && r.day !== st.end) || r.file === st.file);
      const booked = [period, own].find((b) => b.reduce((a, r) => a + BigInt(r.amount), st.opening) === st.closing);
      return booked ? [{ ...st, booked }] : [];
    });
    const whole: { day: string; own: bigint[] }[] = [];
    for (let day = first; day <= last; day = new Date(Date.parse(day) + 864e5).toISOString().slice(0, 10)) {
      const own = ids.flatMap((id) => {
        // On a shared day the later statement has the end of it.
        const st = ledgers.filter((l) => l.account === id && l.start! <= day && l.end! >= day).sort((a, b) => b.start!.localeCompare(a.start!))[0];
        return st ? [st.booked.filter((r) => r.day <= day).reduce((a, r) => a + BigInt(r.amount), st.opening)] : [];
      });
      if (own.length === ids.length) whole.push({ day, own });
    }
    const info = ids.map((id) => inMonth.find((x) => x.account === id)!);
    const chf = await inFrancs(txOf(c), ctx.householdId, whole.flatMap((w) => w.own.map((balance, i) => ({ currency: info[i]!.currency, day: w.day, privateTo: info[i]!.privateTo, balance }))));
    const at = (day: number, account: number) => chf[day * ids.length + account]!;
    const without = new Set(ids.flatMap((_, i) => (whole.some((__, d) => at(d, i) === null) ? [i] : [])));
    const days = without.size === ids.length ? [] : whole.map((w, d) => ({ day: w.day, balance: String(ids.reduce((a, _, i) => (without.has(i) ? a : a + at(d, i)!), 0n)) }));
    const end = whole.at(-1);
    const each = end
      ? info.map((a, i) => ({ id: a.account, number: a.number, name: a.name, currency: a.currency, balance: String(end.own[i]), chf: without.has(i) ? null : String(at(whole.length - 1, i)) }))
      : [];
    return c.json({
      days,
      accounts: ids.length,
      left,
      each,
      unrated: each.filter((a) => a.chf === null).map((a) => a.id),
      // Per currency, the balances at the last day that the total leaves out.
      unconverted: unconvertedOf(each.filter((a) => a.chf === null).map((a) => ({ currency: a.currency, amount: a.balance!, count: 1 }))),
    });
  });

  return app;
}
