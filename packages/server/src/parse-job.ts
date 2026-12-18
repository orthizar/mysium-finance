import { extractDocument, parse as parseDoc, parseCamt053, PARSER_VERSION, reclassify, type Check, type Extracted, type ParsedStatement, type Sql } from "@finance/core";
import { parseCsvFile } from "./csv-job";
import { feeRows, tradeKey } from "./fee-key";
import { coverageOf, labelChecks, storeStatement } from "./statements";
import { pathOf } from "./store";

/** Note on a parse of an OCR'd document that a parser read; it is never booked automatically. */
export const OCR_NOT_BOOKED = "read by OCR; bookings from scans are not created automatically, check against the original";

async function readAndExtract(file: { sha256: string; mime: string }): Promise<Extracted> {
  return extractDocument(new Uint8Array(await Bun.file(pathOf(file.sha256)).arrayBuffer()), file.mime);
}

/** Whether a parse may create an account, a statement and bookings. */
export function mayBook(r: { reconciled: boolean; proof?: boolean; account?: string }): boolean {
  return r.reconciled && !r.proof && !!r.account;
}

/**
 * Parse one stored file and replace its statement and bookings. Idempotent.
 * `extract` and `parse` are replaceable for tests only.
 */
export async function parseFile(sql: Sql, fileId: string, extract = readAndExtract, parse = parseDoc) {
  const [file] = await sql`select id, owner, sha256, name, kind, mime from files where id = ${fileId}`;
  if (!file) return;
  // Files stored before a kind was known (or before its parser existed) are classified again.
  const kind = reclassify(file.kind, file.name);
  if (kind !== file.kind) {
    await sql`update files set kind = ${kind} where id = ${fileId}`;
    file.kind = kind;
  }
  if (file.kind === "camt053") return parseCamtFile(sql, file as FileRow);
  if (file.kind === "csv") return parseCsvFile(sql, file as FileRow);
  // Text-layer PDFs never touch OCR. Photos and scanned PDFs use it when the engine is installed.
  // extractDocument turns OCR failures (crash, timeout, limits) into a note, which ends as a
  // 'review' parse. A file that cannot be read, or text extraction that throws, is NOT swallowed:
  // the job fails and is retried, and the file's existing statements and bookings are kept.
  const ex: Extracted = await extract(file as unknown as { sha256: string; mime: string });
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

  await sql.begin(async (tx) => {
    await tx`update parses set current = false where file_id = ${fileId}`;
    await tx`delete from transactions where file_id = ${fileId}`;
    await tx`delete from statements where file_id = ${fileId}`;
    await tx`delete from trades where file_id = ${fileId}`;
    await tx`delete from fees where file_id = ${fileId}`;
    await tx`delete from holdings where file_id = ${fileId}`;
    if (!r) {
      await tx`insert into parses (file_id, parser, parser_version, status, pages, error)
               values (${fileId}, ${file.kind}, ${PARSER_VERSION}, 'review', ${tx.json(pdf.pages)}, ${note ?? (ocr ? "read by OCR; no parser for this document type yet" : "no parser for this document type yet")})`;
      return;
    }
    if (ocr) {
      // OCR'd documents never create bookings, statements, trades or holdings, even when they
      // reconcile. A scan or photo is often a copy of a PDF statement that is already imported,
      // and a single misread character in a booking text changes its dedupe key, so the same
      // money would be booked twice; a misread amount can also cancel out in the totals. The
      // parse is kept, in review, so the user sees what was read and can upload the original.
      await tx`insert into parses (file_id, parser, parser_version, status, checks, pages, summary, error)
               values (${fileId}, ${file.kind}, ${PARSER_VERSION}, 'review', ${tx.json(r.checks as never)}, ${tx.json(pdf.pages)},
                       ${tx.json({ kind: r.kind, ocr: true, count: 0 } as never)}, ${OCR_NOT_BOOKED})`;
      return;
    }
    const status = r.reconciled ? "ok" : "review";
    if (r.kind === "evidence") {
      // Its cash movement is already a statement booking: store the detail, never a booking.
      await tx`insert into parses (file_id, parser, parser_version, status, checks, pages, summary)
               values (${fileId}, ${file.kind}, ${PARSER_VERSION}, ${status}, ${tx.json(r.checks as never)}, ${tx.json(pdf.pages)},
                       ${tx.json({ kind: "evidence", doc: r.doc, date: r.date ?? null, periodEnd: r.date ?? null, fields: r.fields, boxes: r.boxes, count: 0 } as never)})`;
      for (const t of r.trades) {
        await tx`insert into trades (owner, file_id, kind, trade_date, isin, name, units, price, gross, commission, tax, total, box, dedupe_key)
                 values (${file.owner}, ${fileId}, ${t.kind}, ${t.date}, ${t.isin ?? null}, ${t.name ?? null}, ${t.units ?? null}, ${t.price ?? null},
                   ${t.gross}, ${t.commission}, ${t.tax}, ${t.total}, ${t.box ? tx.json(t.box as never) : null}, ${tradeKey(t)})
                 on conflict (owner, dedupe_key) do nothing`;
      }
      // Fees are a separate ledger: the cash is already a statement booking, so no booking is made here.
      // Only reconciled documents write fees; the key is the document's, not the file's, so the same document twice adds its fees once.
      for (const f of feeRows(r)) {
        // A row stored without a depot (006 backfill, or an older parse) is the same fee: drop it, or /fees counts it twice.
        if (f.account) await tx`delete from fees where owner = ${file.owner} and dedupe_key = ${f.legacyKey} and account is null`;
        await tx`insert into fees (owner, file_id, kind, fee_date, isin, account, amount, dedupe_key)
                 values (${file.owner}, ${fileId}, ${f.kind}, ${f.date}, ${f.isin ?? null}, ${f.account ?? null}, ${f.amount}, ${f.dedupeKey})
                 on conflict (owner, dedupe_key) do nothing`;
      }
      for (const h of r.holdings) {
        await tx`insert into holdings (owner, file_id, as_of, isin, name, currency, units, price, value, box)
                 values (${file.owner}, ${fileId}, ${h.date}, ${h.isin}, ${h.name}, ${h.currency}, ${h.units}, ${h.price}, ${h.value},
                   ${h.box ? tx.json(h.box as never) : null})
                 on conflict (owner, as_of, isin) do nothing`;
      }
      return;
    }
    // A booking confirmation duplicates a statement row and is kept as evidence only. A document
    // that does not reconcile creates no account, statement or booking: it waits in review.
    const books = mayBook(r);
    // A bank account may arrive twice (PDF and camt.053); card bills have one source.
    const cover = books && r.kind === "account" ? await coverageOf(tx as unknown as Sql, file.owner, r.account, { start: r.periodStart, end: r.periodEnd, opening: r.opening, closing: r.closing, kind: file.kind }, fileId) : undefined;
    const checks = cover ? [...r.checks, cover] : r.checks;
    await tx`insert into parses (file_id, parser, parser_version, status, checks, pages, summary)
             values (${fileId}, ${file.kind}, ${PARSER_VERSION}, ${cover && !cover.ok ? "review" : status}, ${tx.json(checks as never)}, ${tx.json(pdf.pages)},
                     ${tx.json({ account: r.account, kind: r.kind, proof: !!r.proof, periodStart: r.periodStart, periodEnd: r.periodEnd, opening: r.opening, closing: r.closing, count: r.txns.length })})`;
    if (books && (cover?.ok ?? true)) await storeStatement(tx as unknown as Sql, file.owner, fileId, r);
  });
}

interface FileRow {
  id: string;
  owner: string;
  sha256: string;
}

/** camt.053: one file may hold several statements, each gated by its own balances. */
async function parseCamtFile(sql: Sql, file: FileRow) {
  const fileId = file.id;
  let stmts: ParsedStatement[] = [];
  let error: string | null = null;
  try {
    stmts = parseCamt053(new Uint8Array(await Bun.file(pathOf(file.sha256)).arrayBuffer()));
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await sql.begin(async (tx) => {
    await tx`update parses set current = false where file_id = ${fileId}`;
    await tx`delete from transactions where file_id = ${fileId}`;
    await tx`delete from statements where file_id = ${fileId}`;
    const perStmt: Check[][] = [];
    for (const s of stmts) {
      // A statement that fails its own balances, or whose period is already booked, creates no bookings.
      const cover = s.account ? await coverageOf(tx as unknown as Sql, file.owner, s.account, { start: s.periodStart, end: s.periodEnd, opening: s.opening, closing: s.closing, kind: "camt053" }, fileId) : undefined;
      perStmt.push(cover ? [...s.checks, cover] : s.checks);
      if (s.reconciled && cover?.ok) await storeStatement(tx as unknown as Sql, file.owner, fileId, s);
    }
    const checks = labelChecks(stmts, perStmt);
    const ok = !error && stmts.length > 0 && stmts.every((s) => s.reconciled) && checks.every((c) => c.ok);
    const first = stmts[0];
    await tx`insert into parses (file_id, parser, parser_version, status, checks, pages, summary, error)
             values (${fileId}, 'camt053', ${PARSER_VERSION}, ${ok ? "ok" : error ? "failed" : "review"}, ${tx.json(checks as never)}, ${tx.json([])},
                     ${tx.json({ account: first?.account ?? "", kind: "account", proof: false, periodStart: first?.periodStart, periodEnd: stmts.at(-1)?.periodEnd, opening: first?.opening ?? 0, closing: stmts.at(-1)?.closing ?? 0, count: stmts.reduce((n, s) => n + s.txns.length, 0), statements: stmts.length } as never)},
                     ${error})`;
  });
}
