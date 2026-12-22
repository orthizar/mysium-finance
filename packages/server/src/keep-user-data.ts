// A re-parse replaces a file's bookings. What a person entered about them (a hand-set category, a
// payback link) is set aside in `reparse_carry` first and put back on the booking it belonged to.
// When that booking cannot be told apart from another one, or the parse books nothing, it stays set
// aside and every later parse tries again. Guessing is never an option.
import { orm, schema, type Tx } from "@finance/core";

const { and, desc, eq, inArray, isNull, ne, or, sql } = orm;
const { accounts, categories, reimbursements, reparseCarry, transactions } = schema;

/** A booking as it was, with what it takes to recognise it among new ones. */
export interface Mark {
  file: string;
  account: string;
  date: string;
  amount: string;
  text: string;
  details: string;
  key: string;
  privateTo: string | null;
  /** How many of the file's bookings shared account, date and amount; and also these details. */
  peers: number;
  peerDetails: number;
  /** The same among those with this text too, and this booking's position in each group. */
  sameText: number;
  rank: number;
  sameDetails: number;
  detailsRank: number;
}

export type Carried = { category: string; booking: Mark } | { expense: Mark; income: Mark };

export interface Row {
  id: string;
  file: string;
  account: string;
  date: string;
  amount: string;
  text: string;
  details: string;
  key: string;
  privateTo: string | null;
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
    file: r.file, account: r.account, date: r.date, amount: r.amount, key: r.key, privateTo: r.privateTo,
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
  const same = inOrder(candidates.filter((c) => flat(c.text) === m.text));
  const twins = same.filter((c) => c.details === m.details);
  if (same.length) {
    if (m.details && m.sameDetails === 1 && twins.length === 1) return twins[0];
    // Fewer or more of them than before: which one is which is anybody's guess.
    if (same.length !== m.sameText) return undefined;
    return twins.length === m.sameDetails ? twins[m.detailsRank] : same[m.rank];
  }
  // The parser now words it differently (a new dedupe key).
  if (m.peers === 1 && candidates.length === 1) return candidates[0];
  const byDetails = candidates.filter((c) => c.details === m.details);
  return m.details && m.peerDetails === 1 && byDetails.length === 1 ? byDetails[0] : undefined;
}

const columns = {
  id: transactions.id,
  file: transactions.fileId,
  account: accounts.number,
  date: transactions.bookingDate,
  amount: sql<string>`${transactions.amount}::text`,
  text: transactions.text,
  details: sql<string>`array_to_string(${transactions.details}, E'\n')`,
  key: transactions.dedupeKey,
  privateTo: transactions.privateTo,
};

const bookings = (tx: Tx) => tx.select(columns).from(transactions).innerJoin(accounts, eq(accounts.id, transactions.accountId));

/** Set aside what a person entered about the bookings of this file, and its links to other files. */
async function setAside(tx: Tx, householdId: string, fileId: string) {
  // Locked: a category or link entered while the parse replaces the rows must not slip in between.
  const locked = await tx
    .select({ id: transactions.id, source: transactions.categorySource, category: transactions.categoryId })
    .from(transactions)
    .where(and(eq(transactions.householdId, householdId), eq(transactions.fileId, fileId)))
    .for("update");
  if (!locked.length) return;
  const ids = locked.map((r) => r.id);
  const links = await tx
    .select({ expense: reimbursements.expenseId, income: reimbursements.incomeId })
    .from(reimbursements)
    .where(and(eq(reimbursements.householdId, householdId), or(inArray(reimbursements.expenseId, ids), inArray(reimbursements.incomeId, ids))));
  const labelled = locked.filter((r) => r.source === "user" && r.category);
  if (!labelled.length && !links.length) return;
  const own = await bookings(tx).where(and(eq(transactions.householdId, householdId), eq(transactions.fileId, fileId)));
  const marks = new Map(own.map((r) => [r.id, markOf(r, own)]));
  const elsewhere = links.flatMap((l) => [l.expense, l.income]).filter((id) => !marks.has(id));
  if (elsewhere.length) {
    const others = await bookings(tx).where(and(eq(transactions.householdId, householdId), inArray(transactions.id, elsewhere)));
    for (const o of others) {
      const file = await bookings(tx).where(and(eq(transactions.householdId, householdId), eq(transactions.fileId, o.file)));
      marks.set(o.id, markOf(o, file));
    }
  }
  for (const r of labelled) {
    const data: Carried = { category: r.category!, booking: marks.get(r.id)! };
    await tx.insert(reparseCarry).values({ householdId, fileId, data });
  }
  for (const l of links) {
    const data: Carried = { expense: marks.get(l.expense)!, income: marks.get(l.income)! };
    await tx.insert(reparseCarry).values({ householdId, fileId: data.expense.file, otherFileId: data.income.file, data });
  }
}

/** The current booking for a mark, if certain and not private to somebody else than it was. */
async function current(tx: Tx, householdId: string, m: Mark): Promise<Row | undefined> {
  const candidates = await bookings(tx).where(
    and(eq(transactions.householdId, householdId), eq(transactions.fileId, m.file), eq(transactions.bookingDate, m.date), sql`${transactions.amount} = ${m.amount}::bigint`, eq(accounts.number, m.account)),
  );
  let hit = find(m, candidates);
  // The same booking now stored from another, overlapping file: the dedupe key is what makes it the same.
  if (!candidates.length && m.sameText === 1) {
    [hit] = await bookings(tx).where(and(eq(transactions.householdId, householdId), eq(transactions.dedupeKey, m.key), ne(transactions.fileId, m.file)));
  }
  return hit && (m.privateTo === null || hit.privateTo === null || hit.privateTo === m.privateTo) ? hit : undefined;
}

/** Put back whatever can now be placed with certainty; newest first, and newer input wins. */
async function putBack(tx: Tx, householdId: string) {
  const entries = await tx.select({ id: reparseCarry.id, data: reparseCarry.data }).from(reparseCarry).where(eq(reparseCarry.householdId, householdId)).orderBy(desc(reparseCarry.createdAt));
  for (const e of entries) {
    const c = e.data as Carried;
    if ("category" in c) {
      const t = await current(tx, householdId, c.booking);
      const [known] = t ? await tx.select({ id: categories.id }).from(categories).where(and(eq(categories.id, c.category), or(isNull(categories.householdId), eq(categories.householdId, householdId)))) : [];
      if (!t || !known) continue;
      await tx
        .update(transactions)
        .set({ categoryId: c.category, categorySource: "user", categoryConfidence: 1 })
        .where(and(eq(transactions.id, t.id), eq(transactions.householdId, householdId), sql`${transactions.categorySource} is distinct from 'user'`));
    } else if ("expense" in c) {
      const expense = await current(tx, householdId, c.expense);
      const income = await current(tx, householdId, c.income);
      if (!expense || !income) continue;
      // An income pays back one expense only: a link made since then stays.
      await tx.insert(reimbursements).values({ householdId, expenseId: expense.id, incomeId: income.id }).onConflictDoNothing({ target: reimbursements.incomeId });
    } else continue;
    await tx.delete(reparseCarry).where(and(eq(reparseCarry.id, e.id), eq(reparseCarry.householdId, householdId)));
  }
}

/** Run `replace`, which may delete and re-insert the bookings of a file, without losing what a person entered. In the parse's transaction. */
export async function keepingUserData<T>(tx: Tx, file: { id: string; householdId: string }, replace: () => Promise<T>): Promise<T> {
  // One re-parse of a household at a time: a link may join two files that are parsed concurrently.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`reparse|${file.householdId}`}, 0))`);
  await setAside(tx, file.householdId, file.id);
  const result = await replace();
  await putBack(tx, file.householdId);
  return result;
}
