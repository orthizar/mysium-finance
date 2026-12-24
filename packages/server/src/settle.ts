// One booking, several sources (RFC 0010). Phone events are the durable thing: the booking made from
// one is created, confirmed by a statement line, and created again when that line goes. `settle`
// brings a household's bookings in line with what is stored, whatever order it arrived in. Money
// rule: a line and its event are counted once; where it cannot be told whether they are one
// payment, the event's booking is listed but not counted (`held`) until the person decides.
import { counterparty, db, merchantKey, orm, schema, type KeptInput, type Scoped, type Tx } from "@finance/core";

import { lockReparse } from "./keep-user-data";

const { and, eq, inArray, isNotNull, isNull, sql } = orm;
const { accounts, bookingSources, categories, files, parses, receipts, reimbursements, statements, transactions } = schema;

export const PHONE_SOURCES = ["wallet", "notification"] as const;
/** A statement line can be dated this many days after the purchase; so a statement proves absence only this far. */
export const DAYS_AFTER = 7;
const DAYS_BEFORE = 1;

export type Source = typeof bookingSources.$inferSelect;
export type Booking = typeof transactions.$inferSelect;
type Account = { id: string; privateTo: string | null };

const day = (iso: string, plus: number) => new Date(Date.parse(iso) + plus * 86_400_000).toISOString().slice(0, 10);
const flat = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
export const isPhone = (s: Pick<Source, "kind">) => (PHONE_SOURCES as readonly string[]).includes(s.kind);
/** Who may see a row may see what `source` says: it is shared, or private to the same person. */
const mayShow = (source: { privateTo: string | null }, row: { privateTo: string | null }) => source.privateTo === null || source.privateTo === row.privateTo;
/** Whether the sender of `event` may see `row`. */
const seenBy = (row: { privateTo: string | null }, event: { privateTo: string | null }) => row.privateTo === null || row.privateTo === event.privateTo;

/** Whether a line can be the payment of an event: same account, amount and currency, dated around it. */
export function compatible(e: Pick<Source, "accountId" | "amount" | "currency" | "date" | "privateTo">, l: Pick<Booking, "accountId" | "amount" | "currency" | "bookingDate" | "purchaseDate" | "privateTo">): boolean {
  if (l.accountId !== e.accountId || l.amount !== e.amount || l.currency !== e.currency || !seenBy(l, e)) return false;
  if (l.purchaseDate) return l.purchaseDate >= day(e.date, -DAYS_BEFORE) && l.purchaseDate <= day(e.date, DAYS_BEFORE);
  return l.bookingDate >= day(e.date, -DAYS_BEFORE) && l.bookingDate <= day(e.date, DAYS_AFTER);
}

export interface Pairing<E, L> {
  event: E;
  line: L;
}

/**
 * The pairs that are certain. Events and lines that can stand for each other form a group; a group is
 * paired when it is one of each, or when every event fits every line and neither the events nor the
 * lines can be told apart (then any pairing means the same). Anything else is left alone.
 */
export function pairs<E, L>(events: E[], lines: L[], fits: (e: E, l: L) => boolean, eventText: (e: E) => string, lineText: (l: L) => string): Pairing<E, L>[] {
  const out: Pairing<E, L>[] = [];
  const seen = new Set<E>();
  for (const start of events) {
    if (seen.has(start)) continue;
    const es = [start];
    const ls: L[] = [];
    seen.add(start);
    for (let i = 0; i < es.length; i++) {
      for (const l of lines) {
        if (ls.includes(l) || !fits(es[i]!, l)) continue;
        ls.push(l);
        for (const e of events) if (!seen.has(e) && fits(e, l)) (seen.add(e), es.push(e));
      }
    }
    if (!ls.length) continue;
    const alike = es.every((e) => ls.every((l) => fits(e, l))) && new Set(es.map(eventText)).size === 1 && new Set(ls.map(lineText)).size === 1;
    if (!(es.length === 1 && ls.length === 1) && !alike) continue;
    // In the order given (by date), so equal purchases keep their order.
    const ordered = events.filter((e) => es.includes(e));
    lines.filter((l) => ls.includes(l)).slice(0, ordered.length).forEach((line, i) => out.push({ event: ordered[i]!, line }));
  }
  return out;
}

/** Every day from `from` to `to` lies in one of the periods. */
export function covered(periods: { start: string | null; end: string | null }[], from: string, to: string): boolean {
  for (let d = from; d <= to; d = day(d, 1)) if (!periods.some((p) => p.start && p.end && p.start <= d && p.end >= d)) return false;
  return true;
}

const bookingOf = async (tx: Tx, hid: string, id: string) => (await tx.select().from(transactions).where(and(eq(transactions.id, id), eq(transactions.householdId, hid))))[0];

/**
 * A booking's name and purchase date from what may be shown to everybody who sees it: the phone's,
 * else the statement's. The text the bank wrote is never changed.
 */
export async function dress(tx: Tx, hid: string, bookingId: string) {
  const t = await bookingOf(tx, hid, bookingId);
  if (!t || !t.fileId) return;
  const sources = await tx.select().from(bookingSources).where(and(eq(bookingSources.householdId, hid), eq(bookingSources.transactionId, t.id)));
  const phone = sources.find((s) => isPhone(s) && mayShow(s, t));
  const line = sources.find((s) => s.fileId === t.fileId && !isPhone(s) && s.kind !== "receipt" && s.kind !== "confirmation");
  const name = phone?.merchant || counterparty(t.text, t.details);
  await tx
    .update(transactions)
    .set({ counterparty: name, merchant: merchantKey(name), purchaseDate: phone ? phone.date : line ? line.purchaseDate : t.purchaseDate })
    .where(and(eq(transactions.id, t.id), eq(transactions.householdId, hid)));
}

/** Put what was entered on a booking that went away onto the one that follows it. */
async function restore(tx: Tx, hid: string, kept: KeptInput, to: Booking) {
  if (kept.category) {
    const [known] = await tx.select({ id: categories.id }).from(categories).where(and(eq(categories.id, kept.category), orm.or(isNull(categories.householdId), eq(categories.householdId, hid))));
    if (known) await tx.update(transactions).set({ categoryId: kept.category, categorySource: "user", categoryConfidence: 1 }).where(and(eq(transactions.id, to.id), eq(transactions.householdId, hid)));
  }
  const link = [...(kept.incomes ?? []).map((i) => [to.id, i] as const), ...(kept.expense ? [[kept.expense, to.id] as const] : [])];
  for (const [expenseId, incomeId] of link) {
    if (!(await bookingOf(tx, hid, expenseId)) || !(await bookingOf(tx, hid, incomeId))) continue;
    await tx.insert(reimbursements).values({ householdId: hid, expenseId, incomeId }).onConflictDoNothing({ target: reimbursements.incomeId });
  }
  if (kept.receipt) await moveReceipt(tx, hid, eq(receipts.id, kept.receipt), to, true);
}

/** Link an applied receipt to `to`, which takes over its privacy, unless `to` has one. */
async function moveReceipt(tx: Tx, hid: string, which: orm.SQL, to: Booking, onlyUnlinked = false) {
  const [taken] = await tx.select({ id: receipts.id }).from(receipts).where(and(eq(receipts.householdId, hid), eq(receipts.transactionId, to.id), eq(receipts.status, "applied")));
  if (taken) return;
  const moved = await tx
    .update(receipts)
    .set({ transactionId: to.id, accountId: to.accountId, privateTo: to.privateTo })
    .where(and(eq(receipts.householdId, hid), which, eq(receipts.status, "applied"), onlyUnlinked ? isNull(receipts.transactionId) : undefined))
    .returning({ file: receipts.fileId });
  for (const r of moved) await tx.update(files).set({ privateTo: to.privateTo }).where(and(eq(files.id, r.file), eq(files.householdId, hid)));
}

/** Delete an event's own booking, first moving what was entered on it to `to`. The phone's entry wins. */
async function replaceBooking(tx: Tx, hid: string, from: Booking, to: Booking) {
  if (from.categorySource === "user" && from.categoryId)
    await tx.update(transactions).set({ categoryId: from.categoryId, categorySource: "user", categoryConfidence: 1 }).where(and(eq(transactions.id, to.id), eq(transactions.householdId, hid)));
  await tx.update(reimbursements).set({ expenseId: to.id }).where(and(eq(reimbursements.expenseId, from.id), eq(reimbursements.householdId, hid)));
  const [paired] = await tx.select({ id: reimbursements.id }).from(reimbursements).where(and(eq(reimbursements.incomeId, to.id), eq(reimbursements.householdId, hid)));
  if (!paired) await tx.update(reimbursements).set({ incomeId: to.id }).where(and(eq(reimbursements.incomeId, from.id), eq(reimbursements.householdId, hid)));
  await moveReceipt(tx, hid, eq(receipts.transactionId, from.id), to);
  await tx.delete(transactions).where(and(eq(transactions.id, from.id), eq(transactions.householdId, hid)));
}

/** Make an event a source of a statement line: its own booking, if any, goes. */
export async function attach(tx: Tx, hid: string, event: Source, lineId: string) {
  const line = await bookingOf(tx, hid, lineId);
  if (!line?.fileId) throw new Error("not a statement booking");
  const own = event.transactionId ? await bookingOf(tx, hid, event.transactionId) : undefined;
  await tx.update(bookingSources).set({ transactionId: line.id, kept: null }).where(and(eq(bookingSources.id, event.id), eq(bookingSources.householdId, hid)));
  if (event.kept) await restore(tx, hid, event.kept, line);
  if (own && own.id !== line.id) {
    if (own.fileId) await dress(tx, hid, own.id);
    else await replaceBooking(tx, hid, own, line);
  }
  await dress(tx, hid, line.id);
}

/** The booking of an event that no statement line names; created when missing. Returns it. */
export async function materialise(tx: Tx, hid: string, event: Source): Promise<Booking> {
  const name = event.merchant || "Card payment";
  const own = event.transactionId ? await bookingOf(tx, hid, event.transactionId) : undefined;
  if (own && !own.fileId) {
    if (own.accountId !== event.accountId)
      await tx.update(transactions).set({ accountId: event.accountId! }).where(and(eq(transactions.id, own.id), eq(transactions.householdId, hid)));
    return { ...own, accountId: event.accountId! };
  }
  const [made] = await tx
    .insert(transactions)
    .values({
      householdId: hid,
      privateTo: event.privateTo,
      accountId: event.accountId!,
      bookingDate: event.date,
      purchaseDate: event.date,
      amount: event.amount,
      currency: event.currency,
      text: name,
      counterparty: name,
      merchant: merchantKey(name),
      // Stable, so that what waits for a re-parse (keep-user-data.ts) finds it again.
      dedupeKey: `event|${event.id}`,
    } as typeof transactions.$inferInsert)
    .returning();
  await tx.update(bookingSources).set({ transactionId: made!.id, kept: null }).where(and(eq(bookingSources.id, event.id), eq(bookingSources.householdId, hid)));
  if (event.kept) await restore(tx, hid, event.kept, made!);
  if (own) await dress(tx, hid, own.id);
  return made!;
}

/** Take an event off the line it was on, which gets its own name back. */
export async function detach(tx: Tx, hid: string, event: Source) {
  if (!event.transactionId) return;
  const line = event.transactionId;
  await tx.update(bookingSources).set({ transactionId: null }).where(and(eq(bookingSources.id, event.id), eq(bookingSources.householdId, hid)));
  await dress(tx, hid, line);
}

/**
 * Payment confirmations (CRE) name a debit a statement has. One is linked to a booking only when the
 * confirmation holds one payment and exactly one booking has its date and amount.
 */
async function linkConfirmations(tx: Tx, hid: string) {
  await tx.delete(bookingSources).where(and(eq(bookingSources.householdId, hid), eq(bookingSources.kind, "confirmation")));
  const docs = await tx
    .select({ file: parses.fileId, privateTo: files.privateTo, summary: parses.summary })
    .from(parses)
    .innerJoin(files, and(eq(files.id, parses.fileId), eq(files.householdId, hid)))
    .where(and(eq(parses.householdId, hid), eq(parses.current, true), eq(parses.status, "ok"), sql`${parses.summary} ->> 'doc' = 'payment_confirmation'`));
  const claims = docs.flatMap((d) => {
    const s = d.summary as { date?: string; fields?: { payments?: number; total?: number; recipient?: string } };
    return s.date && s.fields?.payments === 1 && Number.isSafeInteger(s.fields.total) && s.fields.total! > 0 ? [{ ...d, date: s.date, amount: -BigInt(s.fields.total!), merchant: s.fields.recipient ?? "" }] : [];
  });
  for (const c of claims) {
    const hits = await tx
      .select({ id: transactions.id, privateTo: transactions.privateTo })
      .from(transactions)
      .where(and(eq(transactions.householdId, hid), isNotNull(transactions.fileId), eq(transactions.amount, c.amount), eq(transactions.bookingDate, c.date)));
    const visible = hits.filter((h) => seenBy(h, c));
    // Two confirmations alike cannot be told apart either.
    if (visible.length !== 1 || claims.filter((x) => x.date === c.date && x.amount === c.amount).length !== 1) continue;
    await tx.insert(bookingSources).values({ householdId: hid, privateTo: c.privateTo ?? visible[0]!.privateTo, transactionId: visible[0]!.id, fileId: c.file, kind: "confirmation", amount: c.amount, date: c.date, merchant: c.merchant });
  }
}

/** Bring the household's bookings in line with its sources. Household-wide: run it as the worker. */
export async function settle(tx: Tx, hid: string) {
  await lockReparse(tx, hid);
  await linkConfirmations(tx, hid);
  const load = () =>
    tx
      .select()
      .from(bookingSources)
      .where(and(eq(bookingSources.householdId, hid), inArray(bookingSources.kind, [...PHONE_SOURCES])))
      .orderBy(bookingSources.date, bookingSources.occurredAt, bookingSources.createdAt, bookingSources.id);
  let events = await load();
  if (!events.length) return;
  const accts = new Map<string, Account>((await tx.select({ id: accounts.id, privateTo: accounts.privateTo }).from(accounts).where(eq(accounts.householdId, hid))).map((a) => [a.id, a]));
  /** An event books only into an account its sender may see. */
  const usable = (e: Source) => !e.dismissedAt && !!e.accountId && !!accts.get(e.accountId) && seenBy(accts.get(e.accountId)!, e);

  // What no longer holds: a line its sender may not see any more, or an event that cannot book.
  for (const e of events) {
    if (!e.transactionId) continue;
    const t = await bookingOf(tx, hid, e.transactionId);
    if (!t) continue;
    if (t.fileId) {
      if (e.dismissedAt || !seenBy(t, e)) await detach(tx, hid, e);
      else await dress(tx, hid, t.id);
    } else if (!usable(e)) {
      // The trigger keeps what was entered on it.
      await tx.delete(transactions).where(and(eq(transactions.id, t.id), eq(transactions.householdId, hid)));
    }
  }
  events = await load();

  const lineOrOwn = events.flatMap((e) => (e.transactionId ? [e.transactionId] : []));
  const booked = new Map((lineOrOwn.length ? await tx.select({ id: transactions.id, fileId: transactions.fileId }).from(transactions).where(inArray(transactions.id, lineOrOwn)) : []).map((t) => [t.id, t.fileId]));
  let open = events.filter((e) => usable(e) && !(e.transactionId && booked.get(e.transactionId)));
  const freeLines = async () => {
    const taken = tx.select({ id: bookingSources.transactionId }).from(bookingSources).where(and(eq(bookingSources.householdId, hid), inArray(bookingSources.kind, [...PHONE_SOURCES]), isNotNull(bookingSources.transactionId)));
    const amounts = [...new Set(open.map((e) => e.amount))];
    if (!amounts.length) return [];
    return tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.householdId, hid), isNotNull(transactions.fileId), inArray(transactions.amount, amounts), orm.notInArray(transactions.id, taken)))
      .orderBy(transactions.bookingDate, transactions.dedupeKey);
  };
  const matchable = (e: Source) => !e.separate && e.currency === "CHF";
  // The same day first: it is evidence enough to settle what the wider window leaves open.
  const sameDay = (e: Source, l: Booking) => compatible(e, l) && (l.purchaseDate ?? l.bookingDate) === e.date;
  for (const fits of [sameDay, compatible]) {
    const found = pairs(open.filter(matchable), await freeLines(), fits, (e) => flat(e.merchant), (l) => flat([l.text, ...l.details].join("\n")));
    for (const { event, line } of found) await attach(tx, hid, event, line.id);
    const done = new Set(found.map((p) => p.event.id));
    open = open.filter((e) => !done.has(e.id));
  }

  const lines = await freeLines();
  const periods = open.length
    ? await tx
        .select({ account: statements.accountId, start: statements.periodStart, end: statements.periodEnd, privateTo: statements.privateTo })
        .from(statements)
        .where(and(eq(statements.householdId, hid), eq(statements.reconciled, true)))
    : [];
  for (const e of open) {
    const own = await materialise(tx, hid, e);
    const held =
      e.currency !== "CHF" ? "foreign"
      : e.separate ? null
      : lines.some((l) => compatible(e, l)) ? "duplicate"
      : covered(periods.filter((p) => p.account === e.accountId && seenBy(p, e)), e.date, day(e.date, DAYS_AFTER)) ? "uncovered"
      : null;
    if (own.held !== held) await tx.update(transactions).set({ held }).where(and(eq(transactions.id, own.id), eq(transactions.householdId, hid)));
  }
}

/**
 * Run `fn` for the whole household inside a request's transaction: the worker's view, for matching,
 * which must see every member's events. The request's own context is restored afterwards.
 */
export async function asWorker<T>(sqlTx: Scoped, hid: string, userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  await sqlTx`select set_config('app.user_id', '', true), set_config('app.worker', 'on', true)`;
  const result = await db(sqlTx).transaction(fn);
  await sqlTx`select set_config('app.user_id', ${userId}, true), set_config('app.worker', '', true)`;
  return result;
}

/** `settle` from inside a member's request. */
export const settleInRequest = (sqlTx: Scoped, hid: string, userId: string) => asWorker(sqlTx, hid, userId, (tx) => settle(tx, hid));
