import { visibleTo } from "./scope";
import { alias, check, counterparty, normaliseAccount, orm, schema, type Check, type ParsedStatement, type Tx } from "@finance/core";
const { and, eq, isNull, isNotNull, ne, notInArray, or, sql } = orm;

const { accounts, files, reimbursements, statements, transactions } = schema;

/** A statement's period as ISO dates, inclusive; a missing bound is open. */
export interface Period {
  start?: string | null;
  end?: string | null;
  /** Balances in Rappen, where known; they let a shared boundary day be told from a real overlap. */
  opening?: number;
  closing?: number;
}

export const overlaps = (a: Period, b: Period) =>
  (a.start ?? "") <= (b.end ?? "9999-12-31") && (b.start ?? "") <= (a.end ?? "9999-12-31");

/**
 * `next` follows `prev` and they share only the boundary day: a bank without a period element
 * dates the next opening balance with the day the previous one closed. That is no overlap when
 * the balances chain exactly (the previous closing is the next opening), since the next
 * statement's entries then start after the boundary. Any other shared day stays an overlap.
 */
export const chained = (prev: Period, next: Period) =>
  !!prev.start && !!prev.end && !!next.start && !!next.end &&
  prev.start < prev.end && next.start < next.end &&
  prev.end === next.start &&
  prev.closing !== undefined && prev.closing === next.opening;

/** A stored statement's period and the kind of file it came from. */
export interface Stored extends Period {
  kind: string;
}

/** Sources whose booking texts differ from every other source's, so the per-booking dedupe key is blind to them. */
const reworded = (kind: string) => kind === "camt053" || kind === "csv";

/**
 * Whether a statement may create bookings given the statements already stored for the same
 * household and account. A camt.053 or a CSV export words its booking texts differently from the
 * PDF of the same month (and from each other), so the per-booking dedupe key cannot catch
 * those pairs: any overlap in period keeps the new statement as evidence only, and the failed
 * check sends it to review. Adjacent periods whose balances chain are no overlap.
 *
 * The check applies only where the dedupe key is blind: when the new or the stored statement
 * is a camt.053 or a CSV, in either order. PDF against PDF is left to the dedupe key, as before.
 */
export function coverage(s: Period & { kind: string }, existing: Stored[]): Check {
  const relevant = existing.filter((e) => (reworded(s.kind) || reworded(e.kind)) && overlaps(s, e) && !chained(e, s) && !chained(s, e));
  return check("period not already booked from another statement", 0, relevant.length);
}

/**
 * `coverage` against what the database holds for this household and account. Statements of
 * `exceptFile` are ignored. The per-account advisory lock serialises parses of the same
 * account, so two files cannot both pass.
 */
export async function coverageOf(tx: Tx, householdId: string, account: string, s: Period & { kind: string }, exceptFile: string, viewer: string | null): Promise<Check> {
  const number = normaliseAccount(account);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`statement|${householdId}|${number}`}, 0))`);
  const rows = await tx
    .select({ start: statements.periodStart, end: statements.periodEnd, opening: statements.opening, closing: statements.closing, kind: files.kind })
    .from(statements)
    .innerJoin(accounts, and(eq(accounts.id, statements.accountId), visibleTo(accounts, householdId, viewer)))
    .innerJoin(files, and(eq(files.id, statements.fileId), visibleTo(files, householdId, viewer)))
    .where(and(visibleTo(statements, householdId, viewer), eq(accounts.number, number), ne(statements.fileId, exceptFile)));
  return coverage(s, rows.map((x) => ({ ...x, opening: Number(x.opening), closing: Number(x.closing) })));
}

/** Check names of a file with several statements, made unique by position and period. */
export function labelChecks(stmts: { account: string; periodStart?: string; periodEnd?: string }[], checks: Check[][]): Check[] {
  if (stmts.length < 2) return checks.flat();
  return stmts.flatMap((s, i) => {
    const label = `statement ${i + 1} (${s.account || "no account"}, ${s.periodStart ?? "?"} to ${s.periodEnd ?? "?"})`;
    return (checks[i] ?? []).map((c) => ({ ...c, name: `${label}: ${c.name}` }));
  });
}

/** The check a statement fails when its account number is a housemate's private account: stored nowhere, said generically. */
export const ACCOUNT_REGISTERED = "this account number is already registered in your household";
export const accountRegistered = (): Check => check(ACCOUNT_REGISTERED, 0, 1);

/**
 * Whether the account number already exists in the household as another member's private account.
 * A file may feed a private account only when its uploader is that account's person; any other file
 * (another member's, or one with no recorded uploader) may not touch it (no new rows, no change to the account, no re-tagging).
 */
export async function foreignAccount(tx: Tx, file: { householdId: string; uploadedBy: string | null }, number: string): Promise<boolean> {
  const [a] = await tx.select({ privateTo: accounts.privateTo }).from(accounts).where(and(eq(accounts.householdId, file.householdId), eq(accounts.number, normaliseAccount(number))));
  return !!a?.privateTo && a.privateTo !== file.uploadedBy;
}

/**
 * Accounts private to somebody other than the file's uploader. A parse leaves the file's existing
 * statements and bookings in these accounts exactly as they are (it may not write there any more).
 */
export async function foreignAccountIds(tx: Tx, file: { householdId: string; uploadedBy: string | null }): Promise<string[]> {
  const rows = await tx.select({ id: accounts.id, privateTo: accounts.privateTo }).from(accounts).where(and(eq(accounts.householdId, file.householdId), isNotNull(accounts.privateTo)));
  return rows.filter((a) => a.privateTo !== file.uploadedBy).map((a) => a.id);
}

/** `col not in ids`, or nothing to filter when there are none. */
export const outside = (col: Parameters<typeof notInArray>[0], ids: string[]) => (ids.length ? notInArray(col, ids) : undefined);

/**
 * A parse replaces a file's bookings. Call this before they are deleted and the result after they are
 * stored again: categories the user set and payback links (anyone's) move to the bookings with the same key.
 */
export async function keepUserData(tx: Tx, householdId: string, fileId: string) {
  const mine = eq(transactions.householdId, householdId);
  const categorised = await tx
    .select({ key: transactions.dedupeKey, categoryId: transactions.categoryId, categorySource: transactions.categorySource, categoryConfidence: transactions.categoryConfidence })
    .from(transactions)
    .where(and(mine, eq(transactions.fileId, fileId), eq(transactions.categorySource, "user")));
  const e = alias(transactions, "ke");
  const i = alias(transactions, "ki");
  const links = await tx
    .select({ expense: e.dedupeKey, income: i.dedupeKey })
    .from(reimbursements)
    .innerJoin(e, eq(e.id, reimbursements.expenseId))
    .innerJoin(i, eq(i.id, reimbursements.incomeId))
    .where(and(eq(reimbursements.householdId, householdId), or(eq(e.fileId, fileId), eq(i.fileId, fileId))));
  return async () => {
    for (const { key, ...set } of categorised) await tx.update(transactions).set(set).where(and(mine, eq(transactions.dedupeKey, key)));
    const idOf = async (key: string) => (await tx.select({ id: transactions.id }).from(transactions).where(and(mine, eq(transactions.dedupeKey, key))))[0]?.id;
    for (const l of links) {
      const expenseId = await idOf(l.expense);
      const incomeId = await idOf(l.income);
      if (expenseId && incomeId) await tx.insert(reimbursements).values({ householdId, expenseId, incomeId }).onConflictDoNothing();
    }
  };
}

/** Insert a statement with its bookings; shared by the PDF, XML and CSV parsers. The account is stored without whitespace, upper case. */
export async function storeStatement(tx: Tx, file: { id: string; householdId: string; privateTo: string | null; uploadedBy: string | null }, r: ParsedStatement) {
  const { householdId } = file;
  const fileId = file.id;
  const account = normaliseAccount(r.account);
  if (await foreignAccount(tx, file, account)) throw new Error("account belongs to another member"); // callers check first; never write past it
  // A new account is private when the file is. An existing account keeps its own privacy.
  const [acct] = await tx
    .insert(accounts)
    .values({ householdId, kind: r.kind, number: account, privateTo: file.privateTo })
    .onConflictDoUpdate({ target: [accounts.householdId, accounts.number], set: { kind: r.kind } })
    .returning({ id: accounts.id, privateTo: accounts.privateTo });
  // Rows of an account carry THAT account's privacy (null for a shared account), on every parse: never the
  // file's, which can change between a first parse and a reparse. A file that feeds its uploader's private
  // account becomes private to them. (Evidence rows without an account take the file's privacy, see parse-job.)
  const privateTo = acct!.privateTo;
  if (acct!.privateTo && !file.privateTo) await tx.update(files).set({ privateTo: acct!.privateTo }).where(and(eq(files.id, fileId), eq(files.householdId, householdId), isNull(files.privateTo)));
  await tx.insert(statements).values({
    householdId,
    privateTo,
    accountId: acct!.id,
    fileId,
    periodStart: r.periodStart ?? null,
    periodEnd: r.periodEnd ?? null,
    opening: BigInt(r.opening),
    closing: BigInt(r.closing),
    reconciled: r.reconciled,
  });
  const seen = new Map<string, number>();
  for (const t of r.txns) {
    const base = [account, t.date, t.amount, t.text.toLowerCase().replace(/\s+/g, " ")].join("|");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    await tx
      .insert(transactions)
      .values({
        householdId,
        privateTo,
        accountId: acct!.id,
        fileId,
        bookingDate: t.date,
        valueDate: t.valueDate ?? null,
        purchaseDate: t.purchaseDate ?? null,
        amount: BigInt(t.amount),
        text: t.text,
        details: t.details,
        counterparty: counterparty(t.text, t.details),
        categoryHint: t.categoryHint ?? null,
        fx: t.foreign ?? null,
        boxes: t.boxes,
        dedupeKey: base + "|" + n,
      })
      .onConflictDoNothing({ target: [transactions.householdId, transactions.dedupeKey] });
  }
}
