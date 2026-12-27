import { db, decodeCsv, normaliseAccount, orm, parseCsv, schema, statesCurrency, validateMapping, versionOf, type Check, type CsvMapping, type ParsedStatement, type Scoped } from "@finance/core";
const { and, eq, isNull } = orm;
import { stillWanted } from "./choice";
import { keepingUserData, lockReparse } from "./keep-user-data";
import { replaceScans, scansUnder } from "./scan";
import { accountRegistered, coverageOf, foreignAccount, storeStatement } from "./statements";
import { type Run } from "./scope";
import { settle } from "./settle";
import { blobs } from "./store";

const { accounts, files, parses, settings, transactions, statements } = schema;

/** A CSV may only be a few MB of text; anything larger is not a bank export. Here, not in request.ts: ingest.ts reads it while loading. */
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

/** `matched`: a mapping claims the file (its account anchor agrees) although nothing is booked from it. */
export type Pick = { ok: true; mapping: CsvMapping; statement: ParsedStatement } | { ok: false; matched: boolean; reason: string; checks: Check[] };

/**
 * Choose the mapping for a file. A mapping matches only when the parse reconciles, which
 * includes the account anchor and both statement balances. Exactly one match is used; none or
 * several is a refusal. Nothing is guessed.
 */
export function pickMapping(text: string, all: CsvMapping[], only?: string): Pick {
  // A mapping the uploader picked narrows the choice; it still has to reconcile.
  const mappings = only === undefined ? all : all.filter((m) => m.name === only);
  if (only !== undefined && !mappings.length) return { ok: false, matched: false, reason: `no CSV mapping named ${only}`, checks: [] };
  if (!mappings.length) return { ok: false, matched: false, reason: "no CSV mapping is registered for this account owner", checks: [] };
  const tried = mappings.filter((m) => !checkStorable(m)).map((m) => ({ m, s: parseCsv(text, m) }));
  const hits = tried.filter((t) => t.s.reconciled);
  // Of two that differ only in currency, the one the file itself confirms is meant.
  const sure = hits.filter((h) => statesCurrency(h.m));
  if (sure.length === 1 && hits.every((h) => h === sure[0] || h.s.currency !== sure[0]!.s.currency)) return { ok: true, mapping: sure[0]!.m, statement: sure[0]!.s };
  if (hits.length === 1) return { ok: true, mapping: hits[0]!.m, statement: hits[0]!.s };
  if (hits.length > 1) return { ok: false, matched: true, reason: `ambiguous: ${hits.map((h) => h.m.name).join(", ")} all match`, checks: [] };
  // The checks shown are those of a mapping that names this file's account, then of the one failing least.
  const claims = (s: ParsedStatement) => s.checks.some((c) => c.name === "account matches the file's" && c.ok);
  const failed = (s: ParsedStatement) => s.checks.filter((c) => !c.ok).length;
  const best = tried.sort((a, b) => Number(claims(b.s)) - Number(claims(a.s)) || failed(a.s) - failed(b.s))[0];
  return { ok: false, matched: !!best && claims(best.s), reason: "no registered CSV mapping matches this file and reconciles", checks: best?.s.checks ?? [] };
}

/**
 * Whether the account of a mapping could be in another currency than the mapping's: another mapping
 * reads it in one, or the household has it in one. A file already booked in this currency is settled.
 */
async function currencyInDoubt(tx: Parameters<typeof coverageOf>[0], householdId: string, fileId: string, mappings: CsvMapping[], m: CsvMapping): Promise<boolean> {
  const number = normaliseAccount(m.account);
  const currency = m.currency ?? "CHF";
  const held = await tx.select({ currency: accounts.currency }).from(accounts).where(and(eq(accounts.householdId, householdId), eq(accounts.number, number)));
  if (!mappings.some((x) => normaliseAccount(x.account) === number && (x.currency ?? "CHF") !== currency) && !held.some((a) => a.currency !== currency)) return false;
  const [booked] = await tx
    .select({ id: statements.id })
    .from(statements)
    .innerJoin(accounts, and(eq(accounts.id, statements.accountId), eq(accounts.householdId, householdId)))
    .where(and(eq(statements.householdId, householdId), eq(statements.fileId, fileId), eq(accounts.number, number), eq(accounts.currency, currency)))
    .limit(1);
  return !booked;
}

const rawText = async (sha256: string) => decodeCsv(await blobs().get({ sha256 }));

/** Parse a stored CSV by the household's mappings and replace its statement and bookings. Idempotent. */
export async function parseCsvFile(run: Run, file: { id: string; householdId: string; privateTo: string | null; uploadedBy: string | null; sha256: string; detection: unknown }) {
  const fileId = file.id;
  // A short read, then the file is read and matched with no connection held, then one short write transaction.
  const { mappings, chosen } = await run(async (sql) => {
    const [row] = await db(sql).select({ csvMapping: files.csvMapping }).from(files).where(and(eq(files.id, fileId), eq(files.householdId, file.householdId)));
    return { mappings: await loadMappings(sql, file.householdId), chosen: row?.csvMapping };
  });
  // A picked mapping that was deleted since is not replaced by another: it may have said another currency.
  const pick: Pick = chosen && !mappings.some((m) => m.name === chosen)
    ? { ok: false, matched: true, reason: `the CSV mapping picked for this file (${chosen}) no longer exists: upload the file again and pick one`, checks: [] }
    : pickMapping(await rawText(file.sha256), mappings, chosen ?? undefined);
  await run((sql) => db(sql).transaction(async (tx) => {
    // Existing bookings are replaced only by a parse that reconciles and is not already covered:
    // a deleted or edited mapping must not wipe good data, so otherwise they stay and only a review parse is recorded.
    const hid = file.householdId;
    // Before the file row and before coverageOf's statement lock: the same order as in parse-job, or two jobs deadlock.
    await lockReparse(tx, hid);
    if (!(await stillWanted(tx, file))) return;
    const state = (to: "parsed" | "review" | "held") => tx.update(files).set({ state: to }).where(and(eq(files.id, fileId), eq(files.householdId, hid)));
    const review = async (checks: Check[], error: string | null, summary: object = {}, parser = "csv") => {
      await tx.update(parses).set({ current: false }).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid)));
      await tx.insert(parses).values({ fileId, householdId: file.householdId, parser, parserVersion: versionOf(parser), consentKeys: true, status: "review", checks, pages: [], summary, error });
    };
    if (!pick.ok) {
      if (pick.matched) await state("review");
      else {
        // No mapping claims the file. If it was booked before (a mapping since deleted), it stays as it was.
        const [booked] = await tx.select({ id: statements.id }).from(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, hid))).limit(1);
        if (!booked) await state("held");
      }
      return review(pick.checks, pick.reason);
    }
    const r = pick.statement;
    const foreign = await foreignAccount(tx, file, r.account);
    // The export does not say its currency and this account could be in another: the uploader picks.
    if (!foreign && !chosen && !statesCurrency(pick.mapping) && (await currencyInDoubt(tx, hid, fileId, mappings, pick.mapping))) {
      await state("review");
      return review(r.checks, "this export does not say its currency, and the account could be in another: upload the file again and pick the mapping for its currency", { account: r.account, kind: r.kind, count: 0 }, "csv:" + pick.mapping.name);
    }
    const cover = foreign
      ? accountRegistered()
      : await coverageOf(tx, file.householdId, r.account, r.currency ?? "CHF", { start: r.periodStart, end: r.periodEnd, opening: r.opening, closing: r.closing, kind: "csv" }, fileId, file.privateTo ?? file.uploadedBy);
    // Scans of the period are replaced by this original, or keep it in review (RFC 0009).
    const scans = cover.ok ? await scansUnder(tx, hid, r, fileId, file.privateTo ?? file.uploadedBy) : undefined;
    const checks = [...r.checks, cover, ...(scans && !scans.check.ok ? [scans.check] : [])];
    const [last] = await tx.select({ summary: parses.summary }).from(parses).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid), eq(parses.current, true)));
    const listed = (last?.summary as { unmoved?: unknown[] } | undefined)?.unmoved ?? [];
    const summary = { account: r.account, ...(r.currency && r.currency !== "CHF" ? { currency: r.currency } : {}), kind: r.kind, proof: false, periodStart: r.periodStart, periodEnd: r.periodEnd, opening: r.opening, closing: r.closing, count: r.txns.length };
    await state(cover.ok && scans!.check.ok ? "parsed" : "review");
    if (!cover.ok || !scans!.check.ok) return review(checks, null, { ...summary, ...(scans?.partial.length ? { blockedBy: scans.partial } : {}) }, "csv:" + pick.mapping.name);
    await keepingUserData(tx, file, async () => {
      await tx.update(parses).set({ current: false }).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid)));
      await tx.delete(transactions).where(and(eq(transactions.fileId, fileId), eq(transactions.householdId, hid)));
      await tx.delete(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, hid)));
      const unmoved = [...listed, ...(await replaceScans(tx, hid, scans!.covered, fileId, () => storeStatement(tx, file, r)))];
      await tx.insert(parses).values({ fileId, householdId: file.householdId, parser: "csv:" + pick.mapping.name, parserVersion: versionOf("csv"), consentKeys: true, status: "ok", checks, pages: [], summary: { ...summary, ...(unmoved.length ? { unmoved } : {}) } });
    });
    await settle(tx, hid);
  }));
}

/** For the upload: whether a stored mapping matches, with a message when not. */
export async function matchOnUpload(sql: Scoped, householdId: string, bytes: Uint8Array, only?: string): Promise<string | undefined> {
  if (bytes.length > MAX_CSV_BYTES) return "CSV larger than 5 MB";
  const p = pickMapping(decodeCsv(bytes), await loadMappings(sql, householdId), only);
  if (p.ok) return undefined;
  const failed = p.checks.filter((c) => !c.ok).map((c) => c.name);
  return `CSV skipped: ${p.reason}${failed.length ? ` (failed: ${failed.join("; ")})` : ""}`;
}
