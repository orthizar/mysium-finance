import { check, db, extractDocument, normaliseAccount, orm, parse as parseDoc, parseCamt053, parserId, reclassify, schema, versionOf, type Check, type Extracted, type ParsedStatement, type Scoped } from "@finance/core";
const { and, eq, isNull } = orm;
import { parseCsvFile } from "./csv-job";
import { feeRows, tradeKey } from "./fee-key";
import { keepingUserData } from "./keep-user-data";
import { readConfirmation, replaceScans, SCAN_BLOCKED, SCAN_CHANGED, SCAN_CONFIRM, SCAN_REPLACE, SCAN_REPLACED, scanGate, scanHash, scanLines, scansUnder } from "./scan";
import { accountRegistered, coverageOf, foreignAccount, foreignAccountIds, labelChecks, outside, storeStatement } from "./statements";
import { visibleTo, type Run } from "./scope";
import { blobs } from "./store";

const { accounts, files, fees, holdings, parses, statements, trades, transactions } = schema;

/** Note on a parse of an OCR'd document that is not an account statement: it is never booked. */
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

export interface ParseOptions {
  /** "Read scans again": leave documents with their own text alone. */
  scansOnly?: boolean;
  /** A person confirmed that this text PDF takes the place of these scans' bookings. */
  replace?: { scans: string[]; userId: string };
}

/**
 * Parse one stored file and replace its statement and bookings. Idempotent.
 * `extract` and `parse` are replaceable for tests only.
 */
export async function parseFile(run: Run, fileId: string, extract = readAndExtract, parse = parseDoc, { scansOnly = false, replace }: ParseOptions = {}) {
  // 1. A short transaction: the file row (and its kind, when it is classified again). No connection is held afterwards.
  const file = await run(async (sql) => {
  const [file] = await db(sql)
    .select({ id: files.id, householdId: files.householdId, privateTo: files.privateTo, uploadedBy: files.uploadedBy, sha256: files.sha256, name: files.name, kind: files.kind, mime: files.mime, ocrConfirmed: files.ocrConfirmed })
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
  // "Read scans again": a document with its own text is left exactly as it is.
  if (scansOnly && !ocr && pdf.words.length) return;
  // A confirmed scan that cannot be read this time (engine missing, time limit) keeps its bookings.
  if (file.ocrConfirmed && !pdf.words.length && ex.note) throw new Error(ex.note);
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
  let confirmedAs: string | null = null;
  await run((sql) => db(sql).transaction(async (tx) => {
    await keepingUserData(tx, file, async () => {
    const hid = file.householdId;
    const [f] = await tx.select({ confirmed: files.ocrConfirmed }).from(files).where(and(eq(files.id, fileId), eq(files.householdId, hid)));
    confirmedAs = f?.confirmed ?? null;
    const [booked] = await tx.select({ id: statements.id }).from(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, hid), eq(statements.viaOcr, true))).limit(1);
    // What did not move when an original replaced a scan stays listed on the original.
    const [last] = await tx.select({ summary: parses.summary }).from(parses).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid), eq(parses.current, true)));
    await tx.update(parses).set({ current: false }).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid)));
    // Rows in an account that is now private to somebody else stay as they are.
    const kept = await foreignAccountIds(tx, file);
    await tx.delete(transactions).where(and(eq(transactions.fileId, fileId), eq(transactions.householdId, hid), outside(transactions.accountId, kept)));
    await tx.delete(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, hid), outside(statements.accountId, kept)));
    await tx.delete(trades).where(and(eq(trades.fileId, fileId), eq(trades.householdId, hid)));
    await tx.delete(fees).where(and(eq(fees.fileId, fileId), eq(fees.householdId, hid)));
    await tx.delete(holdings).where(and(eq(holdings.fileId, fileId), eq(holdings.householdId, hid)));
    const base = { fileId, householdId: file.householdId, parser: parserId(file.kind), parserVersion: versionOf(parserId(file.kind)) };
    // A scan that an original replaced stays marked so, however often it is read, while the original is booked.
    let replacedBy = (last?.summary as { replacedBy?: string } | undefined)?.replacedBy;
    if (replacedBy) {
      const [still] = await tx.select({ id: statements.id }).from(statements).where(and(eq(statements.fileId, replacedBy), eq(statements.householdId, hid), eq(statements.viaOcr, false))).limit(1);
      if (!still) replacedBy = undefined;
    }
    if (!r) {
      await tx.insert(parses).values({ ...base, status: "review", pages: pdf.pages, ...(replacedBy ? { summary: { ocr: true, count: 0, replacedBy } } : {}), error: replacedBy ? SCAN_REPLACED : (note ?? (ocr ? "read by OCR; no parser for this document type yet" : "no parser for this document type yet")) });
      return;
    }
    if (ocr && (r.kind !== "account" || r.proof)) {
      // Card bills, proofs and evidence from a scan never create bookings, trades or holdings.
      await tx.insert(parses).values({ ...base, status: "review", checks: r.checks, pages: pdf.pages, summary: { kind: r.kind, ocr: true, count: 0 }, error: OCR_NOT_BOOKED });
      return;
    }
    if (ocr && r.kind === "account") {
      // A scanned statement books only when it fills a gap and a person confirmed this very reading (scan.ts).
      const confirmed = readConfirmation(confirmedAs);
      const hash = scanHash(r);
      const same = confirmed?.hash === hash;
      const gate = await scanGate(tx, file, r, booked || !same ? undefined : confirmed!.userId);
      // Booked before and read the same: the bookings stay, whatever has arrived since.
      const rebooks = !!booked && same && !gate.taken;
      const books = rebooks || (gate.bookable && same && (!gate.newAccount || confirmed!.newAccount));
      if (books) await storeStatement(tx, file, r, { viaOcr: true });
      // A reading of the uploader's own private account is private from the start.
      const [own] = gate.taken ? [] : await tx.select({ privateTo: accounts.privateTo }).from(accounts).where(and(eq(accounts.householdId, hid), eq(accounts.number, normaliseAccount(r.account))));
      if (own?.privateTo) await tx.update(files).set({ privateTo: own.privateTo }).where(and(eq(files.id, fileId), eq(files.householdId, hid), isNull(files.privateTo)));
      const replaced = !books && replacedBy ? replacedBy : undefined;
      const summary = gate.taken || replaced
        ? { kind: r.kind, ocr: true, count: 0, ...(replaced ? { replacedBy: replaced } : {}) }
        : {
            account: r.account, kind: r.kind, ocr: true, proof: false, periodStart: r.periodStart, periodEnd: r.periodEnd, opening: r.opening, closing: r.closing,
            count: books ? r.txns.length : 0,
            scan: { hash, bookable: books || gate.bookable, booked: books, newAccount: gate.newAccount, gapBefore: gate.gapBefore, gapAfter: gate.gapAfter, lines: scanLines(r) },
          };
      const error = books ? null : replaced ? SCAN_REPLACED : !gate.bookable ? SCAN_BLOCKED : confirmed && !same ? SCAN_CHANGED : SCAN_CONFIRM;
      await tx.insert(parses).values({ ...base, status: books ? "ok" : "review", checks: rebooks ? r.checks : gate.checks, pages: pdf.pages, summary, error });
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
      for (const h of r.holdings) {
        await tx
          .insert(holdings)
          .values({ householdId: file.householdId, privateTo: file.privateTo, fileId, asOf: h.date, isin: h.isin, name: h.name, currency: h.currency, units: String(h.units), price: String(h.price), value: BigInt(h.value), box: h.box ?? null })
          .onConflictDoNothing({ target: [holdings.householdId, holdings.asOf, holdings.isin] });
      }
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
    // Scans of the period are replaced by this original, or keep it in review (RFC 0009).
    const scans = books && !taken && r.kind === "account" ? await scansUnder(tx, hid, r, fileId, viewerOf(file)) : undefined;
    // A text PDF may be a scan with a text layer of its own: it takes a scan's place only when a person says so.
    let held: string[] = [];
    if (scans?.check.ok && (cover?.ok ?? true) && scans.covered.length) {
      const [own] = await tx.select({ privateTo: accounts.privateTo }).from(accounts).where(and(eq(accounts.householdId, hid), eq(accounts.number, normaliseAccount(r.account))));
      const allowed = !!replace && scans.covered.every((id) => replace.scans.includes(id)) && (!own?.privateTo || own.privateTo === replace.userId);
      if (!allowed) {
        held = scans.covered;
        if (own?.privateTo) await tx.update(files).set({ privateTo: own.privateTo }).where(and(eq(files.id, fileId), eq(files.householdId, hid), isNull(files.privateTo)));
      }
    }
    const checks = [...r.checks, ...(cover ? [cover] : []), ...(scans && !scans.check.ok ? [scans.check] : []), ...(held.length ? [check("replacing the bookings from a scan is confirmed", 1, 0)] : [])];
    const stores = books && !taken && (cover?.ok ?? true) && (scans?.check.ok ?? true) && !held.length;
    const unmoved = stores ? await replaceScans(tx, hid, scans?.covered ?? [], fileId, () => storeStatement(tx, file, r)) : [];
    const listed = [...((last?.summary as { unmoved?: unknown[] } | undefined)?.unmoved ?? []), ...unmoved];
    await tx.insert(parses).values({
      ...base,
      status: checks.slice(r.checks.length).every((c) => c.ok) ? status : "review",
      checks,
      pages: pdf.pages,
      error: held.length ? SCAN_REPLACE : null,
      summary: {
        ...(held.length ? { replaces: held } : {}),
        account: r.account, kind: r.kind, proof: !!r.proof, periodStart: r.periodStart, periodEnd: r.periodEnd, opening: r.opening, closing: r.closing, count: r.txns.length,
        ...(scans?.partial.length ? { blockedBy: scans.partial } : {}),
        ...(listed.length ? { unmoved: listed } : {}),
      },
    });
    });
    // A confirmation that did not book is spent: the next booking needs a person again.
    if (confirmedAs) {
      const [kept] = await tx.select({ id: statements.id }).from(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, file.householdId), eq(statements.viaOcr, true))).limit(1);
      if (!kept) await tx.update(files).set({ ocrConfirmed: null }).where(and(eq(files.id, fileId), eq(files.householdId, file.householdId), eq(files.ocrConfirmed, confirmedAs)));
    }
  }));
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
  await run((sql) => db(sql).transaction((tx) => keepingUserData(tx, file, async () => {
    const hid = file.householdId;
    const [last] = await tx.select({ summary: parses.summary }).from(parses).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid), eq(parses.current, true)));
    await tx.update(parses).set({ current: false }).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid)));
    const kept = await foreignAccountIds(tx, file);
    await tx.delete(transactions).where(and(eq(transactions.fileId, fileId), eq(transactions.householdId, hid), outside(transactions.accountId, kept)));
    await tx.delete(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, hid), outside(statements.accountId, kept)));
    const perStmt: Check[][] = [];
    const blockedBy: string[] = [];
    const unmoved: unknown[] = [...((last?.summary as { unmoved?: unknown[] } | undefined)?.unmoved ?? [])];
    for (const s of stmts) {
      // A statement that fails its own balances, or whose period is already booked, creates no bookings.
      const taken = !!s.account && (await foreignAccount(tx, file, s.account));
      const cover = taken ? accountRegistered() : s.account ? await coverageOf(tx, file.householdId, s.account, { start: s.periodStart, end: s.periodEnd, opening: s.opening, closing: s.closing, kind: "camt053" }, fileId, viewerOf(file)) : undefined;
      const scans = s.reconciled && !taken && s.account ? await scansUnder(tx, hid, s, fileId, viewerOf(file)) : undefined;
      perStmt.push([...s.checks, ...(cover ? [cover] : []), ...(scans && !scans.check.ok ? [scans.check] : [])]);
      blockedBy.push(...(scans?.partial ?? []));
      if (s.reconciled && cover?.ok && (scans?.check.ok ?? true)) unmoved.push(...(await replaceScans(tx, hid, scans?.covered ?? [], fileId, () => storeStatement(tx, file, s))));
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
      summary: { account: first?.account ?? "", kind: "account", proof: false, periodStart: first?.periodStart, periodEnd: stmts.at(-1)?.periodEnd, opening: first?.opening ?? 0, closing: stmts.at(-1)?.closing ?? 0, count: stmts.reduce((n, s) => n + s.txns.length, 0), statements: stmts.length, ...(blockedBy.length ? { blockedBy } : {}), ...(unmoved.length ? { unmoved } : {}) },
      error,
    });
  })));
}
