// Statements read from a scan (RFC 0009). One misread character changes a booking's dedupe key, so
// nothing here relies on booking text: a scan books only where nothing else covers its period, only
// what a person confirmed, and a text original that arrives later replaces it.
import { check, normaliseAccount, orm, schema, validIban, type Check, type ParsedStatement, type Tx } from "@finance/core";
import { createHash } from "node:crypto";

import { movingUserData, type Unmoved } from "./keep-user-data";
import { visibleTo } from "./scope";
import { accountRegistered, chained, emptyStatement, foreignAccount, lockStatements, overlaps, type Period } from "./statements";

const { and, eq, gte, lte, ne, sql } = orm;
const { accounts, files, parses, statements, transactions } = schema;

export const SCAN_CONFIRM = "read from a scan: compare every line with the image, then press Book from scan";
export const SCAN_CHANGED = "the scan was read differently from what was confirmed: check it again";
export const SCAN_BLOCKED = "read from a scan; it cannot be booked, see the failed checks";
export const SCAN_REPLACED = "replaced by a text original for the same period";
export const SCAN_REPLACE = "would replace bookings read from a scan: confirm below to replace them";

const isoDay = (s: string | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
const dayAfter = (s: string) => new Date(Date.parse(s) + 86_400_000).toISOString().slice(0, 10);

/** What a person confirms: account, period, balances and every line. */
export function scanHash(r: ParsedStatement): string {
  const data = [normaliseAccount(r.account), r.periodStart, r.periodEnd, r.opening, r.closing, r.txns.map((t) => [t.date, t.valueDate ?? null, t.purchaseDate ?? null, t.amount, t.text, t.details])];
  // Named only outside francs, so that what was confirmed before stays confirmed.
  if (r.currency && r.currency !== "CHF") data.push(r.currency);
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

/** `files.ocr_confirmed`: what was confirmed, by whom, and whether the account number was confirmed as new. */
export const confirmation = (hash: string, userId: string, newAccount: boolean) => `${hash}:${userId}:${newAccount ? "new" : ""}`;
export function readConfirmation(s: string | null) {
  const [hash, userId, flag] = (s ?? "").split(":");
  return hash && userId ? { hash, userId, newAccount: flag === "new" } : undefined;
}

interface StoredRow extends Period {
  fileId: string;
  viaOcr: boolean;
  start: string | null;
  end: string | null;
}

/**
 * Every statement of the account (number and currency) in the household, private ones included, other
 * than this file's. Empty ones are left out: a scan cannot book anything twice against them.
 */
async function statementsOf(tx: Tx, householdId: string, number: string, currency: string, exceptFile: string): Promise<StoredRow[]> {
  const rows = await tx
    .select({ fileId: statements.fileId, viaOcr: statements.viaOcr, start: statements.periodStart, end: statements.periodEnd, opening: statements.opening, closing: statements.closing, empty: emptyStatement })
    .from(statements)
    .innerJoin(accounts, and(eq(accounts.id, statements.accountId), eq(accounts.householdId, householdId)))
    .where(and(eq(statements.householdId, householdId), eq(accounts.number, number), eq(accounts.currency, currency), ne(statements.fileId, exceptFile)));
  return rows.filter((x) => !x.empty).map((x) => ({ ...x, opening: Number(x.opening), closing: Number(x.closing) }));
}

const collides = (a: Period, b: Period) => overlaps(a, b) && !chained(a, b) && !chained(b, a);

export interface Gate {
  checks: Check[];
  /** All conditions but the person's confirmation hold. */
  bookable: boolean;
  /** The number is another member's private account: nothing of the reading is kept. */
  taken: boolean;
  newAccount: boolean;
  /** Where the nearest stored statement is not adjacent: its end before, its start after. */
  gapBefore?: string;
  gapAfter?: string;
}

/**
 * Whether an OCR-read account statement may create bookings (RFC 0009, conditions 1 to 5). Takes the
 * account's statement lock, so two files cannot both pass. `confirmedBy` is who is confirming, where
 * this would be the first booking: an account private to somebody else is refused.
 */
export async function scanGate(tx: Tx, file: { id: string; householdId: string; uploadedBy: string | null }, r: ParsedStatement, confirmedBy?: string): Promise<Gate> {
  const hid = file.householdId;
  const number = normaliseAccount(r.account ?? "");
  const currency = r.currency ?? "CHF";
  await lockStatements(tx, hid, number, currency);
  // Privacy is the number's, whatever the currency; whether the account is new is not.
  const siblings = await tx.select({ privateTo: accounts.privateTo, currency: accounts.currency }).from(accounts).where(and(eq(accounts.householdId, hid), eq(accounts.number, number)));
  const account = siblings.find((a) => a.currency === currency);
  const owner = siblings.find((a) => a.privateTo)?.privateTo;
  const taken = !!number && ((await foreignAccount(tx, file, number)) || (!!confirmedBy && !!owner && owner !== confirmedBy));
  if (taken) return { checks: [accountRegistered()], bookable: false, taken, newAccount: false };

  const { periodStart: start, periodEnd: end } = r;
  const period = isoDay(start) && isoDay(end) && start <= end;
  const money = [r.opening, r.closing, ...r.txns.map((t) => t.amount)].every(Number.isSafeInteger);
  // A parser that did not find a balance reports 0 and a failed check.
  const missing = r.checks.some((c) => !c.ok && /balance found/.test(c.name));
  const checks: Check[] = [...r.checks, check("a valid IBAN", 1, validIban(number) ? 1 : 0, "count"), check("period and opening and closing balance read", 1, period && money && !missing ? 1 : 0, "count")];
  const result: Gate = { checks, bookable: false, taken, newAccount: !account };
  if (period) {
    checks.push(check("every booking is dated inside the period", 0, r.txns.filter((t) => !isoDay(t.date) || t.date < start || t.date > end || (!!t.valueDate && !isoDay(t.valueDate))).length, "count"));
    const own = { start, end, opening: r.opening, closing: r.closing };
    const stored = await statementsOf(tx, hid, number, currency, file.id);
    checks.push(check("no stored statement covers this period", 0, stored.filter((s) => collides(own, s)).length, "count"));
    // A booking on the day shared with a chained neighbour is that neighbour's.
    const shared = new Set([...stored.filter((s) => chained(s, own)).map((s) => `${s.fileId}|${start}`), ...stored.filter((s) => chained(own, s)).map((s) => `${s.fileId}|${end}`)]);
    const inside = await tx
      .select({ file: transactions.fileId, date: transactions.bookingDate })
      .from(transactions)
      .innerJoin(accounts, and(eq(accounts.id, transactions.accountId), eq(accounts.householdId, hid)))
      .where(and(eq(transactions.householdId, hid), eq(accounts.number, number), eq(accounts.currency, currency), ne(transactions.fileId, file.id), gte(transactions.bookingDate, start), lte(transactions.bookingDate, end)));
    checks.push(check("no booking is already dated inside this period", 0, inside.filter((t) => !shared.has(`${t.file}|${t.date}`)).length, "count"));

    const prevEnd = stored.flatMap((s) => (s.end && s.end < start ? [s.end] : [])).sort().at(-1);
    const nextStart = stored.flatMap((s) => (s.start && s.start > end ? [s.start] : [])).sort()[0];
    if (prevEnd && dayAfter(prevEnd) === start) checks.push(check("opening balance equals the closing balance of the statement before", 0, stored.filter((s) => s.end === prevEnd && s.closing !== r.opening).length, "count"));
    else if (prevEnd && !stored.some((s) => chained(s, own))) result.gapBefore = prevEnd;
    if (nextStart && dayAfter(end) === nextStart) checks.push(check("closing balance equals the opening balance of the statement after", 0, stored.filter((s) => s.start === nextStart && s.opening !== r.closing).length, "count"));
    else if (nextStart && !stored.some((s) => chained(own, s))) result.gapAfter = nextStart;
  }
  result.bookable = r.kind === "account" && !r.proof && r.reconciled && r.checks.some((c) => c.kind === "total") && checks.every((c) => c.ok);
  return result;
}

/** What parses.summary.scan holds: the reading a person is asked to compare with the image. */
export interface ScanSummary {
  hash: string;
  bookable: boolean;
  booked: boolean;
  newAccount: boolean;
  gapBefore?: string;
  gapAfter?: string;
  lines: { date: string; amount: number; text: string; details: string[]; boxes: ParsedStatement["txns"][number]["boxes"] }[];
}

export const scanLines = (r: ParsedStatement): ScanSummary["lines"] => r.txns.map((t) => ({ date: t.date, amount: t.amount, text: t.text, details: t.details, boxes: t.boxes }));

export interface Coverage {
  check: Check;
  /** Scans whose bookings the original holds: it may take their place. */
  covered: string[];
  /** Scans only partly inside it: a person has to remove their bookings first. */
  partial: string[];
}

/**
 * The scanned statements of the account that a text original's period touches. A scan is covered,
 * and so may be deleted for the original, when its bookings are certainly in the original: the
 * period lies inside the original's; or (a camt.053 or CSV period runs from booking to booking) the
 * balances are equal and every scanned booking is dated inside the original's period; or every
 * scanned booking has its own booking of the same date and amount in the original. Booking text is
 * never compared. Call after `coverageOf`, which takes the account's lock. The failed check names a
 * partly overlapping scan where the original's viewer may see it.
 */
export async function scansUnder(tx: Tx, householdId: string, r: ParsedStatement, exceptFile: string, viewer: string | null): Promise<Coverage> {
  const own = { start: r.periodStart, end: r.periodEnd, opening: r.opening, closing: r.closing };
  const hits = (await statementsOf(tx, householdId, normaliseAccount(r.account), r.currency ?? "CHF", exceptFile)).filter((s) => s.viaOcr && collides(own, s));
  // Each booking of the original stands for one scanned booking only.
  const left = new Map<string, number>();
  for (const t of r.txns) left.set(`${t.date}|${t.amount}`, (left.get(`${t.date}|${t.amount}`) ?? 0) + 1);
  const covered = new Set<string>();
  const partial = new Set<string>();
  for (const s of hits) {
    const lines = await tx
      .select({ date: transactions.bookingDate, amount: transactions.amount })
      .from(transactions)
      .where(and(eq(transactions.householdId, householdId), eq(transactions.fileId, s.fileId)));
    const want = new Map<string, number>();
    for (const t of lines) want.set(`${t.date}|${t.amount}`, (want.get(`${t.date}|${t.amount}`) ?? 0) + 1);
    const dated = !!own.start && !!own.end;
    const within = dated && !!s.start && !!s.end && own.start! <= s.start && own.end! >= s.end;
    const balanced = dated && s.opening === own.opening && s.closing === own.closing && lines.every((t) => t.date >= own.start! && t.date <= own.end!);
    const matched = lines.length > 0 && [...want].every(([k, n]) => (left.get(k) ?? 0) >= n);
    if (within || balanced || matched) {
      covered.add(s.fileId);
      for (const [k, n] of want) left.set(k, Math.max(0, (left.get(k) ?? 0) - n));
    } else partial.add(s.fileId);
  }
  const names: string[] = [];
  for (const id of partial) {
    const [f] = await tx.select({ name: files.name }).from(files).where(and(eq(files.id, id), visibleTo(files, householdId, viewer)));
    names.push(f?.name ?? "a scan of another member");
  }
  const name = names.length ? `no partly overlapping scan (remove the bookings of ${names.join(", ")} first)` : "no partly overlapping scan";
  return { check: check(name, 0, partial.size, "count"), covered: [...covered], partial: [...partial] };
}

/**
 * Delete the covered scans' statements and bookings and store the original with `store`, in the
 * caller's transaction. The scans' parses say they were replaced and their confirmation is void, so
 * they never book again unasked. Returns what a person had entered that did not move.
 */
export async function replaceScans(tx: Tx, householdId: string, covered: string[], original: string, store: () => Promise<void>): Promise<Unmoved[]> {
  if (!covered.length) {
    await store();
    return [];
  }
  return movingUserData(tx, householdId, covered, original, async () => {
    for (const scan of covered) {
      await tx.delete(transactions).where(and(eq(transactions.fileId, scan), eq(transactions.householdId, householdId)));
      await tx.delete(statements).where(and(eq(statements.fileId, scan), eq(statements.householdId, householdId), eq(statements.viaOcr, true)));
      await tx.update(files).set({ ocrConfirmed: null, state: "review" }).where(and(eq(files.id, scan), eq(files.householdId, householdId)));
      await tx
        .update(parses)
        .set({ status: "review", error: SCAN_REPLACED, summary: sql`(${parses.summary} - 'scan') || ${JSON.stringify({ replacedBy: original, count: 0 })}::text::jsonb` })
        .where(and(eq(parses.fileId, scan), eq(parses.householdId, householdId), eq(parses.current, true)));
    }
    await store();
  });
}
