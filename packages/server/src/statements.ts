import { visibleTo } from "./scope";
import { accountKey, check, counterparty, isCurrency, normaliseAccount, orm, schema, type Check, type ParsedStatement, type SourceLine, type Tx } from "@finance/core";
import { chained, overlaps, type Period } from "./periods";
import { contradictions, matchLines, type Doc, type Known } from "./reconcile";
import { dress } from "./settle";
import { followAccount } from "./sharing";
const { and, eq, inArray, isNull, isNotNull, not, notInArray, sql } = orm;

const { accounts, bookingSources, files, parses, statements, transactions } = schema;

export { chained, overlaps, type Period };

/** Whether a stored statement holds no booking and no balance: it only says what its days hold. */
export const emptyStatement = sql<boolean>`${statements.opening} = 0 and ${statements.closing} = 0 and not exists (select 1 from ${bookingSources} join ${transactions} on ${transactions.id} = ${bookingSources.transactionId} where ${bookingSources.fileId} = ${statements.fileId} and ${transactions.accountId} = ${statements.accountId})`;

/** The sources that are documents' lines; the others are receipts, confirmations and phone events. */
const isLine = inArray(bookingSources.kind, ["statement", "camt053", "csv"]);
/** Another document than `fileId` shows this booking too. */
export const shownElsewhere = (fileId: string) =>
  sql<boolean>`exists (select 1 from ${bookingSources} where ${bookingSources.transactionId} = ${transactions.id} and ${bookingSources.kind} in ('statement', 'camt053', 'csv') and ${bookingSources.fileId} <> ${fileId})`;

/** One decision at a time per household, account number (normalised) and currency, until the transaction ends. */
export async function lockStatements(tx: Tx, householdId: string, number: string, currency: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`statement|${householdId}|${accountKey(number, currency)}`}, 0))`);
}

/** The dedupe key without its counter: account, date, amount and the text as worded. */
const keyBase = (number: string, currency: string, t: { date: string; amount: number; text: string }) =>
  [accountKey(number, currency), t.date, t.amount, t.text.toLowerCase().replace(/\s+/g, " ")].join("|");

interface Booked extends Known {
  key: string;
}
type StoredDoc = Doc & { viaOcr: boolean };

/** What the household has of one account: its statements, and its bookings with the files that show them. */
async function stored(tx: Tx, householdId: string, accountId: string) {
  const docs: StoredDoc[] = (
    await tx
      .select({ file: statements.fileId, kind: files.kind, start: statements.periodStart, end: statements.periodEnd, opening: statements.opening, closing: statements.closing, viaOcr: statements.viaOcr, openingDated: statements.openingDated, empty: emptyStatement })
      .from(statements)
      .innerJoin(files, and(eq(files.id, statements.fileId), eq(files.householdId, householdId)))
      .where(and(eq(statements.householdId, householdId), eq(statements.accountId, accountId)))
  )
    .filter((d) => !d.empty)
    .map((d) => ({ ...d, opening: Number(d.opening), closing: Number(d.closing) }));
  const rows = await tx
    .select({ id: transactions.id, fileId: transactions.fileId, date: transactions.bookingDate, amount: transactions.amount, text: transactions.text, key: transactions.dedupeKey, shownBy: bookingSources.fileId })
    .from(transactions)
    .leftJoin(bookingSources, and(eq(bookingSources.transactionId, transactions.id), isLine))
    .where(and(eq(transactions.householdId, householdId), eq(transactions.accountId, accountId), isNotNull(transactions.fileId)))
    .orderBy(transactions.bookingDate, transactions.dedupeKey);
  const books = new Map<string, Booked>();
  for (const r of rows) {
    const b = books.get(r.id) ?? { id: r.id, fileId: r.fileId!, date: r.date, amount: Number(r.amount), text: r.text, key: r.key, shownBy: [] };
    if (r.shownBy && !b.shownBy.includes(r.shownBy)) b.shownBy.push(r.shownBy);
    books.set(r.id, b);
  }
  return { docs, books: [...books.values()] };
}

const linesOf = (r: ParsedStatement) => r.txns.map((t) => ({ date: t.date, amount: t.amount, text: t.text }));
const docOf = (r: ParsedStatement, file: string, kind: string): Doc => ({ file, kind, start: r.periodStart, end: r.periodEnd, openingDated: r.openingDated, opening: r.opening, closing: r.closing });
const match = (number: string, currency: string, next: Doc, r: ParsedStatement, books: Booked[], docs: StoredDoc[]) =>
  matchLines<Booked>(next, linesOf(r), books, docs, (l) => ("key" in l ? (l as Booked).key.slice(0, (l as Booked).key.lastIndexOf("|")) : keyBase(number, currency, l)));

export const CONFLICT = "contradicts a document already booked: nothing was booked from this one. Compare the two and delete the wrong one";

export interface Agreement {
  checks: Check[];
  /** The scanned statements among those contradicted: this file is read again when they go. */
  scans: string[];
}

/**
 * Whether a statement agrees with what the other documents of its account show (reconcile.ts).
 * `except` names statements that are about to be replaced. Takes the account's statement lock.
 */
export async function agreement(tx: Tx, householdId: string, r: ParsedStatement, kind: string, fileId: string, except: string[] = []): Promise<Agreement> {
  const number = normaliseAccount(r.account);
  const currency = r.currency ?? "CHF";
  await lockStatements(tx, householdId, number, currency);
  const [account] = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.householdId, householdId), eq(accounts.number, number), eq(accounts.currency, currency)));
  const out = new Set([fileId, ...except]);
  const had = account ? await stored(tx, householdId, account.id) : { docs: [], books: [] };
  const docs = had.docs.filter((d) => !out.has(d.file));
  const books = had.books.map((b) => ({ ...b, shownBy: b.shownBy.filter((f) => !out.has(f)) })).filter((b) => b.shownBy.length);
  const next = docOf(r, fileId, kind);
  const c = contradictions(next, linesOf(r), books, docs, match(number, currency, next, r, books, docs));
  return {
    checks: [
      check("no booking another document shows is missing from this document", 0, c.missing, "count"),
      check("no booking of this document is missing from another that covers its day", 0, c.extra, "count"),
      check("end-of-day balances agree with other documents", 0, c.balance, "count"),
    ],
    scans: c.files.filter((f) => docs.some((d) => d.file === f && d.viaOcr)),
  };
}

/**
 * Before a file is read again: its bookings go, except those another document shows, which stay with
 * everything a person entered about them. Accounts in `kept` are left as they are.
 */
export async function release(tx: Tx, householdId: string, fileId: string, kept: string[] = []) {
  await tx.delete(transactions).where(and(eq(transactions.fileId, fileId), eq(transactions.householdId, householdId), outside(transactions.accountId, kept), not(shownElsewhere(fileId))));
  const mine = await tx
    .select({ id: bookingSources.id })
    .from(bookingSources)
    .innerJoin(transactions, eq(transactions.id, bookingSources.transactionId))
    .where(and(eq(bookingSources.householdId, householdId), eq(bookingSources.fileId, fileId), isLine, outside(transactions.accountId, kept)));
  if (mine.length) await tx.delete(bookingSources).where(and(eq(bookingSources.householdId, householdId), inArray(bookingSources.id, mine.map((m) => m.id))));
}

/**
 * The file's accounts a reading that is held leaves as they are: those of its held statements, or all
 * of them when none of its statements is accepted.
 */
export async function heldAccounts(tx: Tx, householdId: string, fileId: string, held: ParsedStatement[], all: boolean): Promise<string[]> {
  if (!all && !held.length) return [];
  const rows = await tx
    .select({ id: accounts.id, number: accounts.number, currency: accounts.currency })
    .from(statements)
    .innerJoin(accounts, eq(accounts.id, statements.accountId))
    .where(and(eq(statements.householdId, householdId), eq(statements.fileId, fileId)));
  const keys = new Set(held.map((h) => accountKey(normaliseAccount(h.account), h.currency ?? "CHF")));
  return rows.filter((a) => all || keys.has(accountKey(a.number, a.currency))).map((a) => a.id);
}

/** Whether a statement is of one of the accounts kept: nothing more is stored in those. */
export async function keptAccounts(tx: Tx, householdId: string, ids: string[]) {
  const rows = ids.length ? await tx.select({ number: accounts.number, currency: accounts.currency }).from(accounts).where(and(eq(accounts.householdId, householdId), inArray(accounts.id, ids))) : [];
  const keys = new Set(rows.map((a) => accountKey(a.number, a.currency)));
  return (p: ParsedStatement) => keys.has(accountKey(normaliseAccount(p.account), p.currency ?? "CHF"));
}

/** Give a booking to a document's line: its wording and its place on the page. */
async function ownedBy(tx: Tx, householdId: string, id: string, fileId: string, line: SourceLine) {
  await tx
    .update(transactions)
    .set({
      fileId,
      text: line.text,
      details: line.details,
      counterparty: counterparty(line.text, line.details),
      boxes: line.boxes,
      categoryHint: line.categoryHint,
      valueDate: sql`coalesce(${line.valueDate}::date, ${transactions.valueDate})`,
      purchaseDate: sql`coalesce(${line.purchaseDate}::date, ${transactions.purchaseDate})`,
      ...(line.fx ? { fx: line.fx } : {}),
    })
    .where(and(eq(transactions.id, id), eq(transactions.householdId, householdId)));
  await dress(tx, householdId, id);
}

/**
 * Move the bookings a file owns to another document that shows them: all of them when the file is
 * going (`all`), else those its latest reading no longer shows. Run as the worker.
 */
export async function handOver(tx: Tx, householdId: string, fileId: string, all = false) {
  const owned = await tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.householdId, householdId), eq(transactions.fileId, fileId), shownElsewhere(fileId)));
  for (const t of owned) {
    const sources = await tx
      .select({ file: bookingSources.fileId, line: bookingSources.line })
      .from(bookingSources)
      .innerJoin(files, and(eq(files.id, bookingSources.fileId), eq(files.householdId, householdId)))
      .where(and(eq(bookingSources.householdId, householdId), eq(bookingSources.transactionId, t.id), isLine))
      // A shared document before a private one, an original before a scan, then the oldest.
      .orderBy(sql`${files.privateTo} is not null`, sql`exists (select 1 from ${statements} where ${statements.fileId} = ${files.id} and ${statements.viaOcr})`, files.uploadedAt, files.id);
    if (!all && sources.some((s) => s.file === fileId)) continue;
    const next = sources.find((s) => s.file !== fileId && s.line);
    if (next) await ownedBy(tx, householdId, t.id, next.file!, next.line!);
  }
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
    openingDated: !!r.openingDated,
  });
  if (!existing) await coverEarlier(tx, householdId, { id: acct!.id, privateTo, number: account, currency });
  const had = await stored(tx, householdId, acct!.id);
  const [doc] = await tx.select({ kind: files.kind }).from(files).where(and(eq(files.id, fileId), eq(files.householdId, householdId)));
  const known = match(account, currency, docOf(r, fileId, doc!.kind), r, had.books, had.docs);
  const seen = new Map<string, number>();
  for (const [i, t] of r.txns.entries()) {
    const line: SourceLine = { text: t.text, details: t.details, boxes: t.boxes, valueDate: t.valueDate ?? null, purchaseDate: t.purchaseDate ?? null, categoryHint: t.categoryHint ?? null, fx: t.foreign ?? null };
    const same = known[i];
    if (same) {
      // Already booked: this document becomes one more source of it. An original's wording wins over a scan's.
      const fromScan = !viaOcr && had.docs.some((d) => d.file === same.fileId && d.viaOcr);
      if (same.fileId === fileId || fromScan) await ownedBy(tx, householdId, same.id, fileId, line);
      else
        await tx
          .update(transactions)
          .set({
            valueDate: sql`coalesce(${transactions.valueDate}, ${line.valueDate}::date)`,
            purchaseDate: sql`coalesce(${transactions.purchaseDate}, ${line.purchaseDate}::date)`,
            ...(line.fx ? { fx: sql`coalesce(${transactions.fx}, ${JSON.stringify(line.fx)}::text::jsonb)` } : {}),
          })
          .where(and(eq(transactions.id, same.id), eq(transactions.householdId, householdId)));
      await tx.insert(bookingSources).values({
        householdId,
        privateTo,
        transactionId: same.id,
        fileId,
        kind: doc!.kind === "camt053" || doc!.kind === "csv" ? doc!.kind : "statement",
        amount: BigInt(t.amount),
        currency,
        date: t.date,
        purchaseDate: line.purchaseDate,
        merchant: t.text,
        line,
      });
      continue;
    }
    const base = keyBase(account, currency, t);
    // The next free counter: an equal booking of another document may hold the lower ones.
    for (let n = (seen.get(base) ?? 0) + 1; ; n++) {
      seen.set(base, n);
      const made = await tx
        .insert(transactions)
        .values({
          householdId,
          privateTo,
          accountId: acct!.id,
          fileId,
          bookingDate: t.date,
          valueDate: line.valueDate,
          purchaseDate: line.purchaseDate,
          amount: BigInt(t.amount),
          currency,
          text: t.text,
          details: t.details,
          counterparty: counterparty(t.text, t.details),
          categoryHint: line.categoryHint,
          fx: t.foreign ?? null,
          boxes: t.boxes,
          dedupeKey: base + "|" + n,
        })
        .onConflictDoNothing({ target: [transactions.householdId, transactions.dedupeKey] })
        .returning({ id: transactions.id });
      if (made.length) break;
    }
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
