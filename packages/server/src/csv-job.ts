import { counterparty, decodeCsv, PARSER_VERSION, parseCsv, validateMapping, type Check, type CsvMapping, type ParsedStatement, type Sql } from "@finance/core";
import { pathOf } from "./store";

/** A CSV may only be a few MB of text; anything larger is not a bank export. */
export const MAX_CSV_BYTES = 5 * 1024 * 1024;

/** Settings key holding the owner's mappings: a JSON array of CsvMapping, no migration needed. */
export const MAPPINGS_KEY = "csv_mappings";

export async function loadMappings(sql: Sql, owner: string): Promise<CsvMapping[]> {
  const [row] = await sql`select value from settings where owner = ${owner} and key = ${MAPPINGS_KEY}`;
  return Array.isArray(row?.value) ? (row!.value as CsvMapping[]) : [];
}

/** Why a mapping may not be stored, or undefined. A stored mapping must be able to prove which account a file belongs to. */
export function checkStorable(m: unknown): string | undefined {
  const bad = validateMapping(m);
  if (bad) return bad;
  const mm = m as CsvMapping;
  if (!mm.name.trim()) return "name must not be empty";
  if (!mm.accountAnchor) return "accountAnchor is required for stored mappings: the file itself must name its account, or an export of another account would match";
  return undefined;
}

export type Pick = { ok: true; mapping: CsvMapping; statement: ParsedStatement } | { ok: false; reason: string; checks: Check[] };

/**
 * Choose the mapping for a file. A mapping matches only when the parse reconciles, which
 * includes the account anchor and both statement balances. Exactly one match is used; none or
 * several is a refusal. Nothing is guessed.
 */
export function pickMapping(text: string, mappings: CsvMapping[]): Pick {
  if (!mappings.length) return { ok: false, reason: "no CSV mapping is registered for this account owner", checks: [] };
  const tried = mappings.filter((m) => !checkStorable(m)).map((m) => ({ m, s: parseCsv(text, m) }));
  const hits = tried.filter((t) => t.s.reconciled);
  if (hits.length === 1) return { ok: true, mapping: hits[0]!.m, statement: hits[0]!.s };
  if (hits.length > 1) return { ok: false, reason: `ambiguous: ${hits.map((h) => h.m.name).join(", ")} all match`, checks: [] };
  const best = tried.sort((a, b) => a.s.checks.filter((c) => !c.ok).length - b.s.checks.filter((c) => !c.ok).length)[0];
  return { ok: false, reason: "no registered CSV mapping matches this file and reconciles", checks: best?.s.checks ?? [] };
}

const rawText = async (sha256: string) => decodeCsv(new Uint8Array(await Bun.file(pathOf(sha256)).arrayBuffer()));

/** Parse a stored CSV by the owner's mappings and replace its statement and bookings. Idempotent. */
export async function parseCsvFile(sql: Sql, file: { id: string; owner: string; sha256: string }) {
  const fileId = file.id;
  const mappings = await loadMappings(sql, file.owner);
  const pick = pickMapping(await rawText(file.sha256), mappings);
  await sql.begin(async (tx) => {
    await tx`update parses set current = false where file_id = ${fileId}`;
    await tx`delete from transactions where file_id = ${fileId}`;
    await tx`delete from statements where file_id = ${fileId}`;
    if (!pick.ok) {
      await tx`insert into parses (file_id, parser, parser_version, status, checks, pages, error)
               values (${fileId}, 'csv', ${PARSER_VERSION}, 'review', ${tx.json(pick.checks as never)}, ${tx.json([])}, ${pick.reason})`;
      return;
    }
    const r = pick.statement;
    // Another file (a PDF or camt.053 of the same month) words its bookings differently, so the
    // per-booking dedupe key cannot catch it: any overlapping statement keeps this one as evidence only.
    await tx`select pg_advisory_xact_lock(hashtextextended(${`statement|${file.owner}|${r.account}`}, 0))`;
    const [{ n }] = await tx`select count(*)::int as n from statements s join accounts a on a.id = s.account_id
                             where s.owner = ${file.owner} and a.number = ${r.account}
                               and coalesce(s.period_start, '0001-01-01') <= ${r.periodEnd ?? "9999-12-31"}::date
                               and coalesce(s.period_end, '9999-12-31') >= ${r.periodStart ?? "0001-01-01"}::date`;
    const covered = n > 0;
    const checks = [...r.checks, { name: "period not already booked from another statement", expected: 0, actual: n, ok: !covered }];
    await tx`insert into parses (file_id, parser, parser_version, status, checks, pages, summary)
             values (${fileId}, ${"csv:" + pick.mapping.name}, ${PARSER_VERSION}, ${covered ? "review" : "ok"}, ${tx.json(checks as never)}, ${tx.json([])},
                     ${tx.json({ account: r.account, kind: r.kind, proof: false, periodStart: r.periodStart, periodEnd: r.periodEnd, opening: r.opening, closing: r.closing, count: r.txns.length })})`;
    if (covered) return;
    const [acct] = await tx`
      insert into accounts (owner, kind, number) values (${file.owner}, ${r.kind}, ${r.account})
      on conflict (owner, number) do update set kind = excluded.kind returning id`;
    await tx`insert into statements (owner, account_id, file_id, period_start, period_end, opening, closing, reconciled)
             values (${file.owner}, ${acct!.id}, ${fileId}, ${r.periodStart ?? null}, ${r.periodEnd ?? null}, ${r.opening}, ${r.closing}, true)`;
    const seen = new Map<string, number>();
    for (const t of r.txns) {
      const base = [r.account, t.date, t.amount, t.text.toLowerCase().replace(/\s+/g, " ")].join("|");
      const n2 = (seen.get(base) ?? 0) + 1;
      seen.set(base, n2);
      await tx`insert into transactions (owner, account_id, file_id, booking_date, value_date, amount, text, details, counterparty, boxes, dedupe_key)
               values (${file.owner}, ${acct!.id}, ${fileId}, ${t.date}, ${t.valueDate ?? null}, ${t.amount}, ${t.text}, ${t.details},
                 ${counterparty(t.text, t.details)}, ${tx.json([])}, ${base + "|" + n2})
               on conflict (owner, dedupe_key) do nothing`;
    }
  });
}

/** For the upload: whether a stored mapping matches, with a message when not. */
export async function matchOnUpload(sql: Sql, owner: string, bytes: Uint8Array): Promise<string | undefined> {
  if (bytes.length > MAX_CSV_BYTES) return "CSV larger than 5 MB";
  const p = pickMapping(decodeCsv(bytes), await loadMappings(sql, owner));
  if (p.ok) return undefined;
  const failed = p.checks.filter((c) => !c.ok).map((c) => c.name);
  return `CSV skipped: ${p.reason}${failed.length ? ` (failed: ${failed.join("; ")})` : ""}`;
}
