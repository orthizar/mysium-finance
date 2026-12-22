import { db, extractDocument, orm, parse as parseDoc, parseCamt053, parserId, reclassify, schema, versionOf, type Check, type Extracted, type ParsedEvidence, type ParsedStatement, type Scoped } from "@finance/core";
const { and, eq, isNull, or, sql: q } = orm;
import { parseCsvFile } from "./csv-job";
import { feeRows, tradeKey } from "./fee-key";
import { accountRegistered, coverageOf, foreignAccount, foreignAccountIds, labelChecks, outside, storeStatement } from "./statements";
import { visibleTo, type Run } from "./scope";
import { blobs } from "./store";

const { files, fees, holdings, parses, statements, trades, transactions } = schema;

/** Note on a parse of an OCR'd document that a parser read; it is never booked automatically. */
export const OCR_NOT_BOOKED = "read by OCR; bookings from scans are not created automatically, check against the original";

async function readAndExtract(file: { sha256: string; mime: string }): Promise<Extracted> {
  return extractDocument(await blobs().get(file), file.mime);
}

/** Whose rows a parse of this file may compare with: the person the file is private to, else its uploader (nobody for a legacy shared file). */
export const viewerOf = (f: { privateTo: string | null; uploadedBy: string | null }) => f.privateTo ?? f.uploadedBy;

/** Whether a parse may create an account, a statement and bookings. */
export function mayBook(r: { reconciled: boolean; proof?: boolean; account?: string }): boolean {
  return r.reconciled && !r.proof && !!r.account;
}

/**
 * Parse one stored file and replace its statement and bookings. Idempotent.
 * `extract` and `parse` are replaceable for tests only.
 */
export async function parseFile(run: Run, fileId: string, extract = readAndExtract, parse = parseDoc) {
  // 1. A short transaction: the file row (and its kind, when it is classified again). No connection is held afterwards.
  const file = await run(async (sql) => {
  const [file] = await db(sql)
    .select({ id: files.id, householdId: files.householdId, privateTo: files.privateTo, uploadedBy: files.uploadedBy, sha256: files.sha256, name: files.name, kind: files.kind, mime: files.mime })
    .from(files)
    .where(eq(files.id, fileId));
  if (!file) return undefined;
  // Files stored before a kind was known (or before its parser existed) are classified again.
  const kind = reclassify(file.kind, file.name);
  if (kind !== file.kind) {
    await db(sql).update(files).set({ kind }).where(and(eq(files.id, fileId), eq(files.householdId, file.householdId)));
    file.kind = kind;
  }
  return file;
  });
  if (!file) return;
  if (file.kind === "camt053") return parseCamtFile(run, file);
  if (file.kind === "csv") return parseCsvFile(run, file);
  // Text-layer PDFs never touch OCR. Photos and scanned PDFs use it when the engine is installed.
  // extractDocument turns OCR failures (crash, timeout, limits) into a note, which ends as a
  // 'review' parse. A file that cannot be read, or text extraction that throws, is NOT swallowed:
  // the job fails and is retried, and the file's existing statements and bookings are kept.
  // 2. Outside any transaction: reading the stored file, OCR and parsing can take minutes.
  const ex: Extracted = await extract(file);
  const { pdf, ocr } = ex;
  let note = ex.note;
  let r: ReturnType<typeof parseDoc>;
  try {
    r = pdf.words.length ? parse(file.kind, pdf) : undefined;
  } catch (e) {
    // Misread OCR text can break a parser in ways clean text never does. That is a review parse
    // with a note, not a failed job that retries the same scan. A text PDF still fails loudly.
    if (!ocr) throw e;
    r = undefined;
    note = `read by OCR; the parser could not make sense of it: ${(e as Error).message}`.slice(0, 300);
  }

  // 3. A second short transaction writes everything; the reconcile, overlap and foreign-account decisions are made inside it.
  await run((sql) => db(sql).transaction(async (tx) => {
    const hid = file.householdId;
    await tx.update(parses).set({ current: false }).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid)));
    // Rows in an account that is now private to somebody else stay as they are.
    const kept = await foreignAccountIds(tx, file);
    await tx.delete(transactions).where(and(eq(transactions.fileId, fileId), eq(transactions.householdId, hid), outside(transactions.accountId, kept)));
    await tx.delete(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, hid), outside(statements.accountId, kept)));
    await tx.delete(trades).where(and(eq(trades.fileId, fileId), eq(trades.householdId, hid)));
    await tx.delete(fees).where(and(eq(fees.fileId, fileId), eq(fees.householdId, hid)));
    await tx.delete(holdings).where(and(eq(holdings.fileId, fileId), eq(holdings.householdId, hid)));
    const base = { fileId, householdId: file.householdId, parser: parserId(file.kind), parserVersion: versionOf(parserId(file.kind)) };
    if (!r) {
      await tx.insert(parses).values({ ...base, status: "review", pages: pdf.pages, error: note ?? (ocr ? "read by OCR; no parser for this document type yet" : "no parser for this document type yet") });
      return;
    }
    if (ocr) {
      // OCR'd documents never create bookings, statements, trades or holdings, even when they
      // reconcile. A scan or photo is often a copy of a PDF statement that is already imported,
      // and a single misread character in a booking text changes its dedupe key, so the same
      // money would be booked twice; a misread amount can also cancel out in the totals. The
      // parse is kept, in review, so the user sees what was read and can upload the original.
      await tx.insert(parses).values({ ...base, status: "review", checks: r.checks, pages: pdf.pages, summary: { kind: r.kind, ocr: true, count: 0 }, error: OCR_NOT_BOOKED });
      return;
    }
    const status = r.reconciled ? "ok" : "review";
    if (r.kind === "evidence") {
      // Its cash movement is already a statement booking: store the detail, never a booking.
      await tx.insert(parses).values({
        ...base,
        status,
        checks: r.checks,
        pages: pdf.pages,
        summary: { kind: "evidence", doc: r.doc, date: r.date ?? null, periodEnd: r.date ?? null, fields: r.fields, boxes: r.boxes, count: 0 },
      });
      for (const t of r.trades) {
        await tx
          .insert(trades)
          .values({
            householdId: file.householdId,
            privateTo: file.privateTo,
            fileId,
            kind: t.kind,
            tradeDate: t.date,
            isin: t.isin ?? null,
            name: t.name ?? null,
            units: t.units == null ? null : String(t.units),
            price: t.price == null ? null : String(t.price),
            gross: BigInt(t.gross),
            commission: BigInt(t.commission),
            tax: BigInt(t.tax),
            total: BigInt(t.total),
            box: t.box ?? null,
            dedupeKey: tradeKey(t),
          })
          .onConflictDoNothing({ target: [trades.householdId, trades.dedupeKey] });
      }
      // Fees are a separate ledger: the cash is already a statement booking, so no booking is made here.
      // Only reconciled documents write fees; the key is the document's, not the file's, so the same document twice adds its fees once.
      for (const f of feeRows(r)) {
        // A row stored without a depot (006 backfill, or an older parse) is the same fee: drop it, or /fees counts it twice.
        if (f.account) await tx.delete(fees).where(and(visibleTo(fees, hid, viewerOf(file)), eq(fees.dedupeKey, f.legacyKey), isNull(fees.account)));
        await tx
          .insert(fees)
          .values({ householdId: file.householdId, privateTo: file.privateTo, fileId, kind: f.kind, feeDate: f.date, isin: f.isin ?? null, account: f.account ?? null, amount: BigInt(f.amount), dedupeKey: f.dedupeKey })
          .onConflictDoNothing({ target: [fees.householdId, fees.dedupeKey] });
      }
      await storeHoldings(tx, file, r);
      return;
    }
    // A booking confirmation duplicates a statement row and is kept as evidence only. A document
    // that does not reconcile creates no account, statement or booking: it waits in review.
    const books = mayBook(r);
    // A bank account may arrive twice (PDF and camt.053); card bills have one source.
    // A number that is another member's private account stores nothing and says only that it is taken.
    const taken = books && (await foreignAccount(tx, file, r.account));
    const cover = taken
      ? accountRegistered()
      : books && r.kind === "account"
        ? await coverageOf(tx, file.householdId, r.account, { start: r.periodStart, end: r.periodEnd, opening: r.opening, closing: r.closing, kind: file.kind }, fileId, viewerOf(file))
        : undefined;
    const checks = cover ? [...r.checks, cover] : r.checks;
    await tx.insert(parses).values({
      ...base,
      status: cover && !cover.ok ? "review" : status,
      checks,
      pages: pdf.pages,
      summary: { account: r.account, kind: r.kind, proof: !!r.proof, periodStart: r.periodStart, periodEnd: r.periodEnd, opening: r.opening, closing: r.closing, count: r.txns.length },
    });
    if (books && !taken && (cover?.ok ?? true)) await storeStatement(tx, file, r);
  }));
}

/**
 * One row per security, date and depot. The depot number decides when both sides have one. When
 * either side has none, only identical units and value make it the same position: a second copy is
 * not counted twice, a second depot with other content is kept. Two depots with identical content
 * and no number cannot be told apart and count once. Private rows of others are not compared, so
 * two members' private depots without a number both stay.
 */
async function storeHoldings(tx: Parameters<typeof coverageOf>[0], file: FileRow, r: ParsedEvidence) {
  if (!r.holdings.length) return;
  const hid = file.householdId;
  const account = r.account ?? null;
  // Rows without a depot number have no unique key, so parses of one household take turns here.
  await tx.execute(q`select pg_advisory_xact_lock(hashtextextended(${`holdings|${hid}`}, 0))`);
  for (const h of r.holdings) {
    const position = and(eq(holdings.asOf, h.date), eq(holdings.isin, h.isin));
    const same = and(eq(holdings.units, String(h.units)), eq(holdings.value, BigInt(h.value)));
    // A numbered row replaces the unnumbered one of the same scope (shared, or private to the same person).
    if (account) {
      const scope = file.privateTo ? eq(holdings.privateTo, file.privateTo) : isNull(holdings.privateTo);
      await tx.delete(holdings).where(and(visibleTo(holdings, hid, viewerOf(file)), position, same, scope, isNull(holdings.account)));
    }
    const [seen] = await tx
      .select({ id: holdings.id })
      .from(holdings)
      .where(and(visibleTo(holdings, hid, viewerOf(file)), position, account ? or(eq(holdings.account, account), and(isNull(holdings.account), same)) : same))
      .limit(1);
    if (seen) continue;
    await tx
      .insert(holdings)
      .values({ householdId: hid, privateTo: file.privateTo, fileId: file.id, account, asOf: h.date, isin: h.isin, name: h.name, currency: h.currency, units: String(h.units), price: String(h.price), value: BigInt(h.value), box: h.box ?? null })
      // Another member's private copy of the same numbered depot: the same depot, counted once.
      .onConflictDoNothing();
  }
}

interface FileRow {
  id: string;
  householdId: string;
  privateTo: string | null;
  uploadedBy: string | null;
  sha256: string;
}

/** camt.053: one file may hold several statements, each gated by its own balances. */
async function parseCamtFile(run: Run, file: FileRow) {
  const fileId = file.id;
  let stmts: ParsedStatement[] = [];
  let error: string | null = null;
  // Read outside the try: a store that cannot be read fails the job (retried) and keeps the bookings.
  const bytes = await blobs().get(file);
  try {
    stmts = parseCamt053(bytes);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await run((sql) => db(sql).transaction(async (tx) => {
    const hid = file.householdId;
    await tx.update(parses).set({ current: false }).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid)));
    const kept = await foreignAccountIds(tx, file);
    await tx.delete(transactions).where(and(eq(transactions.fileId, fileId), eq(transactions.householdId, hid), outside(transactions.accountId, kept)));
    await tx.delete(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, hid), outside(statements.accountId, kept)));
    const perStmt: Check[][] = [];
    for (const s of stmts) {
      // A statement that fails its own balances, or whose period is already booked, creates no bookings.
      const taken = !!s.account && (await foreignAccount(tx, file, s.account));
      const cover = taken ? accountRegistered() : s.account ? await coverageOf(tx, file.householdId, s.account, { start: s.periodStart, end: s.periodEnd, opening: s.opening, closing: s.closing, kind: "camt053" }, fileId, viewerOf(file)) : undefined;
      perStmt.push(cover ? [...s.checks, cover] : s.checks);
      if (s.reconciled && cover?.ok) await storeStatement(tx, file, s);
    }
    const checks = labelChecks(stmts, perStmt);
    const ok = !error && stmts.length > 0 && stmts.every((s) => s.reconciled) && checks.every((c) => c.ok);
    const first = stmts[0];
    await tx.insert(parses).values({
      fileId,
      householdId: file.householdId,
      parser: "camt053",
      parserVersion: versionOf("camt053"),
      status: ok ? "ok" : error ? "failed" : "review",
      checks,
      pages: [],
      summary: { account: first?.account ?? "", kind: "account", proof: false, periodStart: first?.periodStart, periodEnd: stmts.at(-1)?.periodEnd, opening: first?.opening ?? 0, closing: stmts.at(-1)?.closing ?? 0, count: stmts.reduce((n, s) => n + s.txns.length, 0), statements: stmts.length },
      error,
    });
  }));
}
