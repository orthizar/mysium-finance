import { visibleTo } from "./scope";
import { accountKey, check, counterparty, isCurrency, normaliseAccount, orm, schema, type Check, type ParsedStatement, type Tx } from "@finance/core";
import { followAccount } from "./sharing";
const { and, eq, isNull, isNotNull, ne, notInArray, sql } = orm;

const { accounts, files, parses, statements, transactions } = schema;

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

/** Whether a stored statement holds no booking and no balance: it only says what its days hold. */
export const emptyStatement = sql<boolean>`${statements.opening} = 0 and ${statements.closing} = 0 and not exists (select 1 from ${transactions} where ${transactions.fileId} = ${statements.fileId} and ${transactions.accountId} = ${statements.accountId})`;

/** A stored statement's period and the kind of file it came from. */
export interface Stored extends Period {
  kind: string;
  /** It holds no booking and both balances are zero, so nothing can be booked twice against it. */
  empty?: boolean;
}

/**
 * Sources whose booking texts differ from every other source's, so the per-booking dedupe key is blind to
 * them. Yuh prints the same booking in a monthly statement and in an overview, wrapped differently.
 */
const reworded = (kind: string) => kind === "camt053" || kind === "csv" || kind === "yuh";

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
  // Yuh prints periods that include both end days, so a day two statements share is in both.
  const chains = (e: Stored) => s.kind !== "yuh" && e.kind !== "yuh" && (chained(e, s) || chained(s, e));
  const relevant = existing.filter((e) => !e.empty && (reworded(s.kind) || reworded(e.kind)) && overlaps(s, e) && !chains(e));
  return check("period not already booked from another statement", 0, relevant.length, "count");
}

/** One decision at a time per household, account number (normalised) and currency, until the transaction ends. */
export async function lockStatements(tx: Tx, householdId: string, number: string, currency: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`statement|${householdId}|${accountKey(number, currency)}`}, 0))`);
}

/**
 * `coverage` against what the database holds for this household, account number and currency. Statements of
 * `exceptFile` are ignored, and so are statements read from a scan: an original replaces them (scan.ts). The per-account advisory lock serialises parses of the same
 * account, so two files cannot both pass.
 */
export async function coverageOf(tx: Tx, householdId: string, account: string, currency: string, s: Period & { kind: string }, exceptFile: string, viewer: string | null): Promise<Check> {
  const number = normaliseAccount(account);
  await lockStatements(tx, householdId, number, currency);
  const rows = await tx
    .select({
      start: statements.periodStart, end: statements.periodEnd, opening: statements.opening, closing: statements.closing, kind: files.kind,
      empty: emptyStatement,
    })
    .from(statements)
    .innerJoin(accounts, and(eq(accounts.id, statements.accountId), visibleTo(accounts, householdId, viewer)))
    .innerJoin(files, and(eq(files.id, statements.fileId), visibleTo(files, householdId, viewer)))
    .where(and(visibleTo(statements, householdId, viewer), eq(accounts.number, number), eq(accounts.currency, currency), ne(statements.fileId, exceptFile), eq(statements.viaOcr, false)));
  return coverage(s, rows.map((x) => ({ ...x, opening: Number(x.opening), closing: Number(x.closing) })));
}

/** Check names of a file with several statements, made unique by position and period. */
export function labelChecks(stmts: { account: string; currency?: string; periodStart?: string; periodEnd?: string }[], checks: Check[][]): Check[] {
  if (stmts.length < 2) return checks.flat();
  return stmts.flatMap((s, i) => {
    const label = `statement ${i + 1} (${s.account || "no account"}${s.currency && s.currency !== "CHF" ? ` ${s.currency}` : ""}, ${s.periodStart ?? "?"} to ${s.periodEnd ?? "?"})`;
    return (checks[i] ?? []).map((c) => ({ ...c, name: `${label}: ${c.name}` }));
  });
}

/** The check a statement fails when its account number is a housemate's private account: stored nowhere, said generically. */
export const ACCOUNT_REGISTERED = "this account number is already registered in your household";
export const accountRegistered = (): Check => check(ACCOUNT_REGISTERED, 0, 1, "count");

/**
 * Whether the account number already exists in the household as another member's private account,
 * in any currency: privacy is a property of the number (RFC 0012).
 * A file may feed a private account only when its uploader is that account's person; any other file
 * (another member's, or one with no recorded uploader) may not touch it (no new rows, no change to the account, no re-tagging).
 */
export async function foreignAccount(tx: Tx, file: { householdId: string; uploadedBy: string | null }, number: string): Promise<boolean> {
  const rows = await tx.select({ privateTo: accounts.privateTo }).from(accounts).where(and(eq(accounts.householdId, file.householdId), eq(accounts.number, normaliseAccount(number))));
  return rows.some((a) => !!a.privateTo && a.privateTo !== file.uploadedBy);
}

/**
 * Accounts private to somebody other than the file's uploader. A parse leaves the file's existing
 * statements and bookings in these accounts exactly as they are (it may not write there any more).
 */
export async function foreignAccountIds(tx: Tx, file: { householdId: string; uploadedBy: string | null }): Promise<string[]> {
  const rows = await tx.select({ id: accounts.id, privateTo: accounts.privateTo }).from(accounts).where(and(eq(accounts.householdId, file.householdId), isNotNull(accounts.privateTo)));
  return rows.filter((a) => a.privateTo !== file.uploadedBy).map((a) => a.id);
}

/**
 * Whether a document that names `named` is about the account `number`: the number itself, or the IBAN
 * around it (a portfolio prints the account number, seven digits or more, which its IBAN contains).
 */
export function namesAccount(number: string, named: string): boolean {
  const digits = normaliseAccount(named).replace(/[.-]/g, "");
  return number === normaliseAccount(named) || (/^\d{7,}$/.test(digits) && /^CH\d{2}/.test(number) && number.slice(4).includes(digits));
}

/** Who the private accounts an evidence document names belong to; none when every such account is shared. */
export async function privateOwners(tx: Tx, householdId: string, named: string): Promise<string[]> {
  const rows = await tx.select({ number: accounts.number, privateTo: accounts.privateTo }).from(accounts).where(and(eq(accounts.householdId, householdId), isNotNull(accounts.privateTo)));
  return rows.filter((a) => namesAccount(a.number, named)).map((a) => a.privateTo!);
}

/** `col not in ids`, or nothing to filter when there are none. */
export const outside = (col: Parameters<typeof notInArray>[0], ids: string[]) => (ids.length ? notInArray(col, ids) : undefined);

/**
 * Insert a statement with its bookings; shared by the PDF, XML and CSV parsers. The account is stored
 * without whitespace, upper case, once per number and currency. The caller holds the household's
 * re-parse lock (`lockReparse`), as a privacy change does, so the number's privacy cannot move meanwhile.
 */
export async function storeStatement(tx: Tx, file: { id: string; householdId: string; privateTo: string | null; uploadedBy: string | null }, r: ParsedStatement, { viaOcr = false } = {}) {
  const { householdId } = file;
  const fileId = file.id;
  const account = normaliseAccount(r.account);
  if (await foreignAccount(tx, file, account)) throw new Error("account belongs to another member"); // callers check first; never write past it
  const currency = r.currency ?? "CHF";
  // The last gate before money is stored: a statement and its bookings are in one supported currency.
  if (!isCurrency(currency) || r.txns.some((t) => (t.currency ?? "CHF") !== currency)) throw new Error("statement and bookings must share one supported currency");
  const [existing] = await tx.select({ id: accounts.id, privateTo: accounts.privateTo }).from(accounts).where(and(eq(accounts.householdId, householdId), eq(accounts.number, account), eq(accounts.currency, currency)));
  // A currency the document never used opens no account; a known one learns what its days hold.
  if (r.coverageOnly) {
    if (!existing) return;
    if (existing.privateTo && !file.privateTo) await followAccount(tx, file, existing.privateTo);
    await tx.insert(statements).values({ householdId, privateTo: existing.privateTo, accountId: existing.id, fileId, periodStart: r.periodStart ?? null, periodEnd: r.periodEnd ?? null, opening: 0n, closing: 0n, reconciled: r.reconciled, viaOcr });
    return;
  }
  // A new account is private when the file is, unless the number already exists in another currency:
  // then it is as private (or shared) as that. An existing account keeps its own privacy.
  const [sibling] = await tx.select({ privateTo: accounts.privateTo }).from(accounts).where(and(eq(accounts.householdId, householdId), eq(accounts.number, account))).limit(1);
  const [acct] = await tx
    .insert(accounts)
    .values({ householdId, kind: r.kind, number: account, currency, privateTo: sibling ? sibling.privateTo : file.privateTo })
    .onConflictDoUpdate({ target: [accounts.householdId, accounts.number, accounts.currency], set: { kind: r.kind } })
    .returning({ id: accounts.id, privateTo: accounts.privateTo });
  // Rows of an account carry THAT account's privacy (null for a shared account), on every parse: never the
  // file's, which can change between a first parse and a reparse. A file that feeds its uploader's private
  // account becomes private to them. (Evidence rows without an account take the file's privacy, see parse-job.)
  const privateTo = acct!.privateTo;
  if (acct!.privateTo && !file.privateTo) await followAccount(tx, file, acct!.privateTo);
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
    viaOcr,
  });
  if (!existing) await coverEarlier(tx, householdId, { id: acct!.id, privateTo, number: account, currency });
  const seen = new Map<string, number>();
  for (const t of r.txns) {
    const base = [accountKey(account, currency), t.date, t.amount, t.text.toLowerCase().replace(/\s+/g, " ")].join("|");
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
        currency,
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

/** What `parses.summary.empty` holds: the currencies a document lists and never used. */
export interface EmptySection {
  account: string;
  currency: string;
  periodStart?: string;
  periodEnd?: string;
}

/**
 * A new account takes over what documents read before it existed said of it (`coverageOnly`), so
 * that the order of uploads does not decide whether a phone event counts (settle.ts). A file that
 * may not feed a private account is left out.
 */
async function coverEarlier(tx: Tx, householdId: string, account: { id: string; privateTo: string | null; number: string; currency: string }) {
  const found = await tx
    .select({ fileId: parses.fileId, summary: parses.summary, filePrivate: files.privateTo, uploadedBy: files.uploadedBy })
    .from(parses)
    .innerJoin(files, and(eq(files.id, parses.fileId), eq(files.householdId, householdId)))
    .where(and(eq(parses.householdId, householdId), eq(parses.current, true), sql`${parses.summary} -> 'empty' @> ${JSON.stringify([{ account: account.number, currency: account.currency }])}::text::jsonb`));
  for (const d of found) {
    if (account.privateTo && d.uploadedBy !== account.privateTo) continue;
    for (const e of (d.summary as { empty: EmptySection[] }).empty) {
      if (e.account !== account.number || e.currency !== account.currency) continue;
      await tx.insert(statements).values({ householdId, privateTo: account.privateTo, accountId: account.id, fileId: d.fileId, periodStart: e.periodStart ?? null, periodEnd: e.periodEnd ?? null, opening: 0n, closing: 0n, reconciled: true, viaOcr: !!(d.summary as { ocr?: boolean }).ocr });
      if (account.privateTo && !d.filePrivate) await followAccount(tx, { id: d.fileId, householdId }, account.privateTo);
    }
  }
}
