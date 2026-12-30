// A re-parse replaces a file's bookings. What a person entered about them (a hand-set category, a
// payback link) is set aside in `reparse_carry` first and put back on the booking it belonged to.
// When that booking cannot be told apart from another one, or the parse books nothing, it stays set
// aside and every later parse tries again. Guessing is never an option.
import { orm, schema, type Db, type Tx } from "@finance/core";

import { visible, type Ctx } from "./scope";
import { shownElsewhere } from "./statements";

const { and, desc, eq, inArray, isNull, ne, not, or, sql } = orm;
const { accounts, categories, files, parses, receipts, reimbursements, reparseCarry, transactions } = schema;

/** A booking as it was, with what it takes to recognise it among new ones. */
export interface Mark {
  /** Null: a phone event's unconfirmed booking (RFC 0010), known by its key alone. */
  file: string | null;
  account: string;
  date: string;
  amount: string;
  text: string;
  details: string;
  key: string;
  privateTo: string | null;
  /** The parser and version that read it, where those alone decide the dedupe keys; else null. */
  by: string | null;
  /** How many of the file's bookings shared account, date and amount; and also these details. */
  peers: number;
  peerDetails: number;
  /** The same among those with this text too, and this booking's position in each group. */
  sameText: number;
  rank: number;
  sameDetails: number;
  detailsRank: number;
}

export type Carried = { category: string; booking: Mark } | { expense: Mark; income: Mark } | { receipt: string; matched: Mark; changed: string };

export interface Row {
  id: string;
  file: string | null;
  account: string;
  date: string;
  amount: string;
  text: string;
  details: string;
  key: string;
  privateTo: string | null;
  by: string | null;
}

const flat = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const occurrence = (r: Row) => Number(r.key.slice(r.key.lastIndexOf("|") + 1)) || 0;
const inOrder = (rows: Row[]) => [...rows].sort((a, b) => occurrence(a) - occurrence(b));
const sameSlot = (a: Pick<Row, "file" | "account" | "date" | "amount">, b: Pick<Row, "file" | "account" | "date" | "amount">) =>
  a.file === b.file && a.account === b.account && a.date === b.date && a.amount === b.amount;

/** The mark of one of `fileRows`, all bookings of its file. */
export function markOf(r: Row, fileRows: Row[]): Mark {
  const peers = inOrder(fileRows.filter((x) => sameSlot(x, r)));
  const same = peers.filter((x) => flat(x.text) === flat(r.text));
  const twins = same.filter((x) => x.details === r.details);
  return {
    file: r.file, account: r.account, date: r.date, amount: r.amount, key: r.key, privateTo: r.privateTo, by: r.by,
    text: flat(r.text), details: r.details,
    peers: peers.length,
    peerDetails: peers.filter((x) => x.details === r.details).length,
    sameText: same.length,
    rank: same.findIndex((x) => x.id === r.id),
    sameDetails: twins.length,
    detailsRank: twins.findIndex((x) => x.id === r.id),
  };
}

/**
 * The booking a mark stands for among the candidates (same file, account, date and amount), or
 * undefined when that is not certain.
 */
export function find(m: Mark, candidates: Row[]): Row | undefined {
  // The same file read by the same parser gives the same keys.
  const exact = m.by ? candidates.find((c) => c.key === m.key && c.by === m.by) : undefined;
  if (exact) return exact;
  const same = inOrder(candidates.filter((c) => flat(c.text) === m.text));
  const twins = same.filter((c) => c.details === m.details);
  if (same.length) {
    if (m.details && m.sameDetails === 1 && twins.length === 1) return twins[0];
    // Fewer or more of them than before: which one is which is anybody's guess.
    if (same.length !== m.sameText) return undefined;
    if (twins.length === m.sameDetails && twins.length) return twins[m.detailsRank];
    // Other details than before. Order only counts between bookings that are alike, then and now.
    return m.sameDetails === m.sameText && same.every((c) => c.details === same[0]!.details) ? same[m.rank] : undefined;
  }
  // The parser now words it differently (a new dedupe key).
  if (m.peers === 1 && candidates.length === 1) return candidates[0];
  const byDetails = candidates.filter((c) => c.details === m.details);
  return m.details && m.peerDetails === 1 && byDetails.length === 1 ? byDetails[0] : undefined;
}

// The account as its dedupe keys name it (`accountKey`): number and currency. A CHF account is its
// number alone, as in what was set aside before RFC 0012, and in what `forget_held` compares.
const account = sql<string>`case when ${accounts.currency} = 'CHF' then ${accounts.number} else ${accounts.number} || '/' || ${accounts.currency} end`;

const columns = {
  id: transactions.id,
  file: transactions.fileId,
  account,
  date: transactions.bookingDate,
  amount: sql<string>`${transactions.amount}::text`,
  text: transactions.text,
  details: sql<string>`array_to_string(${transactions.details}, E'\n')`,
  key: transactions.dedupeKey,
  privateTo: transactions.privateTo,
  // A CSV's mapping can change under the same name, and camt.053 numbers its keys per statement: neither is stable.
  by: sql<string | null>`(select p.parser || '@' || p.parser_version from ${parses} p where p.file_id = ${transactions.fileId} and p.current and p.parser <> 'camt053' and p.parser not like 'csv%')`,
};

const bookings = (tx: Tx) => tx.select(columns).from(transactions).innerJoin(accounts, eq(accounts.id, transactions.accountId));

/** Set aside what a person entered about the bookings of this file, and its links to other files. */
async function setAside(tx: Tx, householdId: string, fileId: string) {
  // Locked: a category or link entered while the parse replaces the rows must not slip in between.
  const locked = await tx
    .select({ id: transactions.id, source: transactions.categorySource, category: transactions.categoryId })
    .from(transactions)
    // What another document shows stays on its row (statements.ts, `release`): nothing to set aside.
    .where(and(eq(transactions.householdId, householdId), eq(transactions.fileId, fileId), not(shownElsewhere(fileId))))
    .for("update");
  if (!locked.length) return;
  const ids = locked.map((r) => r.id);
  const links = await tx
    .select({ expense: reimbursements.expenseId, income: reimbursements.incomeId })
    .from(reimbursements)
    .where(and(eq(reimbursements.householdId, householdId), or(inArray(reimbursements.expenseId, ids), inArray(reimbursements.incomeId, ids))));
  const labelled = locked.filter((r) => r.source === "user" && r.category);
  const split = await tx
    .select({ id: receipts.id, booking: receipts.transactionId, changed: sql<string>`${receipts.updatedAt}::text` })
    .from(receipts)
    .where(and(eq(receipts.householdId, householdId), eq(receipts.status, "applied"), inArray(receipts.transactionId, ids)));
  if (!labelled.length && !links.length && !split.length) return;
  const own = await bookings(tx).where(and(eq(transactions.householdId, householdId), eq(transactions.fileId, fileId)));
  const marks = new Map(own.map((r) => [r.id, markOf(r, own)]));
  const elsewhere = links.flatMap((l) => [l.expense, l.income]).filter((id) => !marks.has(id));
  if (elsewhere.length) {
    const others = await bookings(tx).where(and(eq(transactions.householdId, householdId), inArray(transactions.id, elsewhere)));
    for (const o of others) {
      const file = o.file ? await bookings(tx).where(and(eq(transactions.householdId, householdId), eq(transactions.fileId, o.file))) : [o];
      marks.set(o.id, markOf(o, file));
    }
  }
  for (const r of labelled) {
    const data: Carried = { category: r.category!, booking: marks.get(r.id)! };
    await tx.insert(reparseCarry).values({ householdId, fileId, data });
  }
  for (const s of split) {
    const data: Carried = { receipt: s.id, matched: marks.get(s.booking!)!, changed: s.changed };
    await tx.insert(reparseCarry).values({ householdId, fileId, data });
  }
  for (const l of links) {
    const data: Carried = { expense: marks.get(l.expense)!, income: marks.get(l.income)! };
    // One of the two is a booking of this file, so one names a file.
    await tx.insert(reparseCarry).values({ householdId, fileId: (data.expense.file ?? data.income.file)!, otherFileId: data.expense.file ? data.income.file : null, data });
  }
}

/** The current booking for a mark, if certain and not private to somebody else than it was. */
async function current(tx: Tx, householdId: string, m: Mark): Promise<Row | undefined> {
  if (m.file === null) {
    const [own] = await bookings(tx).where(and(eq(transactions.householdId, householdId), eq(transactions.dedupeKey, m.key)));
    return own && (m.privateTo === null || own.privateTo === null || own.privateTo === m.privateTo) ? own : undefined;
  }
  const candidates = await bookings(tx).where(
    and(eq(transactions.householdId, householdId), eq(transactions.fileId, m.file), eq(transactions.bookingDate, m.date), sql`${transactions.amount} = ${m.amount}::bigint`, eq(account, m.account)),
  );
  let hit = find(m, candidates);
  // The same booking now stored from another, overlapping file: the dedupe key is what makes it the same.
  if (!candidates.length && m.sameText === 1) {
    [hit] = await bookings(tx).where(and(eq(transactions.householdId, householdId), eq(transactions.dedupeKey, m.key), ne(transactions.fileId, m.file)));
  }
  return hit && (m.privateTo === null || hit.privateTo === null || hit.privateTo === m.privateTo) ? hit : undefined;
}

/** Apply one set-aside entry where `resolve` names its bookings for certain; false leaves it set aside. */
async function apply(tx: Tx, householdId: string, c: Carried, resolve: (m: Mark) => Promise<Row | undefined>): Promise<boolean> {
  if ("category" in c) {
    const t = await resolve(c.booking);
    const [known] = t ? await tx.select({ id: categories.id }).from(categories).where(and(eq(categories.id, c.category), or(isNull(categories.householdId), eq(categories.householdId, householdId)))) : [];
    if (!t || !known) return false;
    await tx
      .update(transactions)
      .set({ categoryId: c.category, categorySource: "user", categoryConfidence: 1 })
      .where(and(eq(transactions.id, t.id), eq(transactions.householdId, householdId), sql`${transactions.categorySource} is distinct from 'user'`));
    return true;
  }
  if ("receipt" in c) {
    const [r] = await tx
      .select({ status: receipts.status, booking: receipts.transactionId, file: receipts.fileId, privateTo: receipts.privateTo, changed: sql<string>`${receipts.updatedAt}::text` })
      .from(receipts)
      .where(and(eq(receipts.id, c.receipt), eq(receipts.householdId, householdId)));
    // Removed, linked again or changed by a person since: what was set aside is out of date.
    if (!r || r.status !== "applied" || r.booking || r.changed !== c.changed) return true;
    const t = await resolve(c.matched);
    const [taken] = t ? await tx.select({ id: receipts.id }).from(receipts).where(and(eq(receipts.householdId, householdId), eq(receipts.transactionId, t.id), eq(receipts.status, "applied"))) : [];
    if (!t || taken) return false;
    // The booking's account may have changed its privacy meanwhile: the receipt and its photo follow.
    await tx.update(receipts).set({ transactionId: t.id, privateTo: t.privateTo, accountId: sql`(select ${transactions.accountId} from ${transactions} where ${transactions.id} = ${t.id})` }).where(and(eq(receipts.id, c.receipt), eq(receipts.householdId, householdId)));
    if (t.privateTo !== r.privateTo) await tx.update(files).set({ privateTo: t.privateTo, sharing: null }).where(and(eq(files.id, r.file), eq(files.householdId, householdId)));
    return true;
  }
  if (!("expense" in c)) return false;
  const expense = await resolve(c.expense);
  const income = await resolve(c.income);
  if (!expense || !income) return false;
  // An income pays back one expense only: a link made since then stays.
  await tx.insert(reimbursements).values({ householdId, expenseId: expense.id, incomeId: income.id }).onConflictDoNothing({ target: reimbursements.incomeId });
  return true;
}

const forget = (tx: Tx, householdId: string, id: string) => tx.delete(reparseCarry).where(and(eq(reparseCarry.id, id), eq(reparseCarry.householdId, householdId)));

/** Put back whatever can now be placed with certainty; newest first, and newer input wins. */
async function putBack(tx: Tx, householdId: string) {
  const entries = await tx.select({ id: reparseCarry.id, data: reparseCarry.data }).from(reparseCarry).where(eq(reparseCarry.householdId, householdId)).orderBy(desc(reparseCarry.createdAt));
  for (const e of entries) {
    if (await apply(tx, householdId, e.data as Carried, (m) => current(tx, householdId, m))) await forget(tx, householdId, e.id);
  }
}

/** Something a person had entered on a scan's booking that no single booking of the original takes over. */
export interface Unmoved {
  date: string;
  amount: number;
  text: string;
  what: "category" | "payback link" | "receipt split";
}

/**
 * A text original replaces the bookings of scans (RFC 0009). `replace` deletes theirs and stores the
 * original's. A hand-set category or payback link moves when date and amount name exactly one
 * booking on both sides; the rest stays set aside and is returned, to be listed for the user. The
 * caller holds the re-parse lock of the household (`keepingUserData`).
 */
export async function movingUserData(tx: Tx, householdId: string, scanFiles: string[], originalFile: string, replace: () => Promise<void>): Promise<Unmoved[]> {
  for (const scan of scanFiles) await setAside(tx, householdId, scan);
  await replace();
  const entries = await tx
    .select({ id: reparseCarry.id, data: reparseCarry.data })
    .from(reparseCarry)
    .where(and(eq(reparseCarry.householdId, householdId), or(inArray(reparseCarry.fileId, scanFiles), inArray(reparseCarry.otherFileId, scanFiles))))
    .orderBy(desc(reparseCarry.createdAt));
  const resolve = async (m: Mark): Promise<Row | undefined> => {
    if (!scanFiles.includes(m.file!)) return current(tx, householdId, m);
    const hits = await bookings(tx).where(
      and(eq(transactions.householdId, householdId), eq(transactions.fileId, originalFile), eq(transactions.bookingDate, m.date), sql`${transactions.amount} = ${m.amount}::bigint`, eq(account, m.account)),
    );
    const hit = m.peers === 1 && hits.length === 1 ? hits[0] : undefined;
    return hit && (m.privateTo === null || hit.privateTo === null || hit.privateTo === m.privateTo) ? hit : undefined;
  };
  const unmoved = new Map<string, Unmoved>();
  for (const e of entries) {
    const c = e.data as Carried;
    if (await apply(tx, householdId, c, resolve)) await forget(tx, householdId, e.id);
    else {
      // Only the scan's side is named: the other booking of a link may be private to somebody else.
      const m = "category" in c ? c.booking : "receipt" in c ? c.matched : scanFiles.includes(c.expense.file!) ? c.expense : c.income;
      const u: Unmoved = { date: m.date, amount: Number(m.amount), text: m.text, what: "category" in c ? "category" : "receipt" in c ? "receipt split" : "payback link" };
      unmoved.set(JSON.stringify([u, m.key]), u);
    }
  }
  return [...unmoved.values()];
}

/**
 * One re-parse of a household at a time: a link may join two files that are parsed concurrently.
 * A parse job takes this before any other lock (the statement lock of `coverageOf`), or two jobs
 * deadlock. Taking it again in the same transaction is free.
 */
export async function lockReparse(tx: Pick<Tx, "execute">, householdId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`reparse|${householdId}`}, 0))`);
}

/**
 * A person has just labelled this booking (`booking`) or paired this income (`income`): whatever
 * was set aside for it is older than that and must never come back. Where it cannot be told whose
 * it was (bookings alike in text), it is dropped too. Members cannot read what is set aside, so a
 * database function does it (migration 018).
 */
export async function forgetHeld(d: Db, ctx: Ctx, bookingId: string, side: "booking" | "income") {
  const [t] = await d
    .select({ file: transactions.fileId, account: transactions.accountId, date: transactions.bookingDate, amount: sql<string>`${transactions.amount}::text`, key: transactions.dedupeKey, number: account })
    .from(transactions)
    .innerJoin(accounts, and(eq(accounts.id, transactions.accountId), visible(accounts, ctx)))
    .where(and(eq(transactions.id, bookingId), visible(transactions, ctx)));
  // An unconfirmed booking has no file: nothing is ever set aside for it.
  if (!t?.file) return;
  // Choices set aside under another current booking's own text are that booking's, not this one's.
  const others = await d
    .select({ text: transactions.text })
    .from(transactions)
    .where(and(visible(transactions, ctx), eq(transactions.fileId, t.file), eq(transactions.accountId, t.account), eq(transactions.bookingDate, t.date), sql`${transactions.amount} = ${t.amount}::bigint`, ne(transactions.id, bookingId)));
  const texts = sql.join(others.map((o) => sql`${flat(o.text)}`), sql`, `);
  await d.execute(sql`select forget_held(${side}, ${t.file}::uuid, ${t.number}, ${t.date}, ${t.amount}, ${t.key}, array[${texts}]::text[])`);
}

/** Run `replace`, which may delete and re-insert the bookings of a file, without losing what a person entered. In the parse's transaction. */
export async function keepingUserData<T>(tx: Tx, file: { id: string; householdId: string }, replace: () => Promise<T>): Promise<T> {
  await lockReparse(tx, file.householdId);
  await setAside(tx, file.householdId, file.id);
  const result = await replace();
  await putBack(tx, file.householdId);
  return result;
}
