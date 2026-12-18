import { check, counterparty, normaliseAccount, type Check, type ParsedStatement, type Sql } from "@finance/core";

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
 * owner and account. A camt.053 or a CSV export words its booking texts differently from the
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
 * `coverage` against what the database holds for this owner and account. Statements of
 * `exceptFile` are ignored. The per-account advisory lock serialises parses of the same
 * account, so two files cannot both pass.
 */
export async function coverageOf(tx: Sql, owner: string, account: string, s: Period & { kind: string }, exceptFile: string): Promise<Check> {
  const number = normaliseAccount(account);
  await tx`select pg_advisory_xact_lock(hashtextextended(${`statement|${owner}|${number}`}, 0))`;
  const rows = await tx`select s.period_start::text as start, s.period_end::text as "end", s.opening::text as opening, s.closing::text as closing, f.kind
                        from statements s join accounts a on a.id = s.account_id join files f on f.id = s.file_id
                        where s.owner = ${owner} and a.number = ${number} and s.file_id <> ${exceptFile}`;
  return coverage(s, (rows as unknown as { start: string | null; end: string | null; opening: string; closing: string; kind: string }[]).map((x) => ({ ...x, opening: Number(x.opening), closing: Number(x.closing) })));
}

/** Check names of a file with several statements, made unique by position and period. */
export function labelChecks(stmts: { account: string; periodStart?: string; periodEnd?: string }[], checks: Check[][]): Check[] {
  if (stmts.length < 2) return checks.flat();
  return stmts.flatMap((s, i) => {
    const label = `statement ${i + 1} (${s.account || "no account"}, ${s.periodStart ?? "?"} to ${s.periodEnd ?? "?"})`;
    return (checks[i] ?? []).map((c) => ({ ...c, name: `${label}: ${c.name}` }));
  });
}

/** Insert a statement with its bookings; shared by the PDF, XML and CSV parsers. The account is stored without whitespace, upper case. */
export async function storeStatement(tx: Sql, owner: string, fileId: string, r: ParsedStatement) {
  const account = normaliseAccount(r.account);
  const [acct] = await tx`
    insert into accounts (owner, kind, number) values (${owner}, ${r.kind}, ${account})
    on conflict (owner, number) do update set kind = excluded.kind returning id`;
  await tx`insert into statements (owner, account_id, file_id, period_start, period_end, opening, closing, reconciled)
           values (${owner}, ${acct!.id}, ${fileId}, ${r.periodStart ?? null}, ${r.periodEnd ?? null}, ${r.opening}, ${r.closing}, ${r.reconciled})`;
  const seen = new Map<string, number>();
  for (const t of r.txns) {
    const base = [account, t.date, t.amount, t.text.toLowerCase().replace(/\s+/g, " ")].join("|");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    await tx`insert into transactions (owner, account_id, file_id, booking_date, value_date, purchase_date, amount, text, details,
               counterparty, category_hint, fx, boxes, dedupe_key)
             values (${owner}, ${acct!.id}, ${fileId}, ${t.date}, ${t.valueDate ?? null}, ${t.purchaseDate ?? null}, ${t.amount}, ${t.text},
               ${t.details}, ${counterparty(t.text, t.details)}, ${t.categoryHint ?? null}, ${t.foreign ? tx.json(t.foreign) : null},
               ${tx.json(t.boxes as never)}, ${base + "|" + n})
             on conflict (owner, dedupe_key) do nothing`;
  }
}
