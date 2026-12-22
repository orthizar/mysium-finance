import { db, decodeCsv, orm, parseCsv, schema, validateMapping, versionOf, type Check, type CsvMapping, type ParsedStatement, type Scoped } from "@finance/core";
const { and, eq, isNull } = orm;
import { keepingUserData, lockReparse } from "./keep-user-data";
import { replaceScans, scansUnder } from "./scan";
import { accountRegistered, coverageOf, foreignAccount, storeStatement } from "./statements";
import { type Run } from "./scope";
import { blobs } from "./store";

const { parses, settings, transactions, statements } = schema;

/** A CSV may only be a few MB of text; anything larger is not a bank export. */
export const MAX_CSV_BYTES = 5 * 1024 * 1024;

/** Settings key holding the household's mappings: a JSON array of CsvMapping, no migration needed. */
export const MAPPINGS_KEY = "csv_mappings";

export async function loadMappings(sql: Scoped, householdId: string): Promise<CsvMapping[]> {
  const [row] = await db(sql).select({ value: settings.value }).from(settings).where(and(eq(settings.householdId, householdId), isNull(settings.userId), eq(settings.key, MAPPINGS_KEY)));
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

const rawText = async (sha256: string) => decodeCsv(await blobs().get({ sha256 }));

/** Parse a stored CSV by the household's mappings and replace its statement and bookings. Idempotent. */
export async function parseCsvFile(run: Run, file: { id: string; householdId: string; privateTo: string | null; uploadedBy: string | null; sha256: string }) {
  const fileId = file.id;
  // A short read, then the file is read and matched with no connection held, then one short write transaction.
  const mappings = await run((sql) => loadMappings(sql, file.householdId));
  const pick = pickMapping(await rawText(file.sha256), mappings);
  await run((sql) => db(sql).transaction(async (tx) => {
    // Existing bookings are replaced only by a parse that reconciles and is not already covered:
    // a deleted or edited mapping must not wipe good data, so otherwise they stay and only a review parse is recorded.
    const hid = file.householdId;
    const review = async (checks: Check[], error: string | null, summary: object = {}, parser = "csv") => {
      await tx.update(parses).set({ current: false }).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid)));
      await tx.insert(parses).values({ fileId, householdId: file.householdId, parser, parserVersion: versionOf(parser), status: "review", checks, pages: [], summary, error });
    };
    if (!pick.ok) return review(pick.checks, pick.reason);
    await lockReparse(tx, hid); // before coverageOf takes the statement lock, as in parse-job
    const r = pick.statement;
    const cover = (await foreignAccount(tx, file, r.account))
      ? accountRegistered()
      : await coverageOf(tx, file.householdId, r.account, { start: r.periodStart, end: r.periodEnd, opening: r.opening, closing: r.closing, kind: "csv" }, fileId, file.privateTo ?? file.uploadedBy);
    // Scans of the period are replaced by this original, or keep it in review (RFC 0009).
    const scans = cover.ok ? await scansUnder(tx, hid, r.account, r, fileId, file.privateTo ?? file.uploadedBy) : undefined;
    const checks = [...r.checks, cover, ...(scans && !scans.check.ok ? [scans.check] : [])];
    const [last] = await tx.select({ summary: parses.summary }).from(parses).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid), eq(parses.current, true)));
    const listed = (last?.summary as { unmoved?: unknown[] } | undefined)?.unmoved ?? [];
    const summary = { account: r.account, kind: r.kind, proof: false, periodStart: r.periodStart, periodEnd: r.periodEnd, opening: r.opening, closing: r.closing, count: r.txns.length };
    if (!cover.ok || !scans!.check.ok) return review(checks, null, { ...summary, ...(scans?.partial.length ? { blockedBy: scans.partial } : {}) }, "csv:" + pick.mapping.name);
    await keepingUserData(tx, file, async () => {
      await tx.update(parses).set({ current: false }).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid)));
      await tx.delete(transactions).where(and(eq(transactions.fileId, fileId), eq(transactions.householdId, hid)));
      await tx.delete(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, hid)));
      const unmoved = [...listed, ...(await replaceScans(tx, hid, scans!.covered, fileId, () => storeStatement(tx, file, r)))];
      await tx.insert(parses).values({ fileId, householdId: file.householdId, parser: "csv:" + pick.mapping.name, parserVersion: versionOf("csv"), status: "ok", checks, pages: [], summary: { ...summary, ...(unmoved.length ? { unmoved } : {}) } });
    });
  }));
}

/** For the upload: whether a stored mapping matches, with a message when not. */
export async function matchOnUpload(sql: Scoped, householdId: string, bytes: Uint8Array): Promise<string | undefined> {
  if (bytes.length > MAX_CSV_BYTES) return "CSV larger than 5 MB";
  const p = pickMapping(decodeCsv(bytes), await loadMappings(sql, householdId));
  if (p.ok) return undefined;
  const failed = p.checks.filter((c) => !c.ok).map((c) => c.name);
  return `CSV skipped: ${p.reason}${failed.length ? ` (failed: ${failed.join("; ")})` : ""}`;
}
