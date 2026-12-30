import { check, db, extractDocument, isRevolutCryptoCsv, kindFor, normaliseAccount, orm, parse as parseDoc, parseCamt053, parseRevolutCryptoCsv, parserId, reclassify, schema, versionOf, type Check, type Extracted, type ParsedEvidence, type ParsedStatement, type Scoped } from "@finance/core";
const { and, eq, isNull, or, sql: q } = orm;
import { chosen, stillWanted, userParser } from "./choice";
type SQL = NonNullable<ReturnType<typeof and>>;
/** Depot numbers are printed with or without dots, dashes and spaces. */
const sameDepot = (column: (typeof schema.holdings)["account"] | (typeof schema.trades)["account"], depot: string) =>
  q`regexp_replace(${column}, '[^0-9A-Za-z]', '', 'g') = ${depot.replace(/[^0-9A-Za-z]/g, "")}`;
import { parseCsvFile } from "./csv-job";
import { feeRows, tradeKey } from "./fee-key";
import { keepingUserData, type Unmoved } from "./keep-user-data";
import { detectAll, docTypeFor, route, type Route } from "./route";
import { readConfirmation, replaceScans, SCAN_BLOCKED, SCAN_CHANGED, SCAN_CONFIRM, SCAN_REPLACE, SCAN_REPLACED, scanGate, scanHash, scanLines, scansUnder } from "./scan";
import { accountRegistered, coverageOf, foreignAccount, foreignAccountIds, labelChecks, outside, privateOwners, storeStatement, type EmptySection } from "./statements";
import { visibleTo, type Run } from "./scope";
import { settle } from "./settle";
import { applySharing, followAccount, heldInDoubt, isPersonal, maybePersonal } from "./sharing";
import { blobs } from "./store";

const { accounts, files, fees, holdings, parses, priceStatus, statements, trades, transactions } = schema;

/** A reading in another currency than CHF says so, for the figures shown from it. */
export const currencyOf = (r: { currency?: string } | undefined) => (r?.currency && r.currency !== "CHF" ? { currency: r.currency } : {});

/** For `parses.summary.empty`: the currencies the document lists and never used (statements.ts, `coverEarlier`). */
const emptySections = (parts: ParsedStatement[]): EmptySection[] =>
  parts.filter((p) => p.coverageOnly).map((p) => ({ account: normaliseAccount(p.account), currency: p.currency ?? "CHF", periodStart: p.periodStart, periodEnd: p.periodEnd }));

/** Note on a parse of an OCR'd document that is not an account statement: it is never booked. */
export const OCR_NOT_BOOKED = "read by OCR; bookings from scans are not created automatically, check against the original";

async function readAndExtract(file: { sha256: string; mime: string }): Promise<Extracted> {
  return extractDocument(await blobs().get(file), file.mime);
}

/** More pages than this are not handed to a parser (RFC 0004). */
export const MAX_PDF_PAGES = 200;

/** Where a document stands (files.state). */
export type FileState = "parsed" | "review" | "unrecognised" | "held";

const setState = (tx: ReturnType<typeof db>, f: { id: string; householdId: string }, state: FileState, more: { docType?: string | null; detection?: unknown } = {}) =>
  tx.update(files).set({ state, ...more }).where(and(eq(files.id, f.id), eq(files.householdId, f.householdId)));

/** A PDF that needs a password is kept and flagged for review; any other extraction failure stays a failed job. */
async function readOrFlag(file: { sha256: string; mime: string }, extract: typeof readAndExtract): Promise<Extracted> {
  try {
    return await extract(file);
  } catch (e) {
    if ((e as Error).name !== "PasswordException") throw e;
    return { pdf: { pages: [], words: [] }, ocr: false, unread: true, note: "encrypted PDF: upload a copy without a password" };
  }
}

/** Whose rows a parse of this file may compare with: the person the file is private to, else its uploader (nobody for a legacy shared file). */
export const viewerOf = (f: { privateTo: string | null; uploadedBy: string | null }) => f.privateTo ?? f.uploadedBy;

/**
 * The account a document names when nothing is booked from it (a scan, evidence). Not `account`,
 * which means bookings: `llm_file_allowed` asks a private account's owner before the file goes to a
 * model. Every parse written sets `consentKeys`, which says these keys were recorded.
 */
const readAccount = (r: { account?: string }) => (r.account ? { readAccount: r.account } : {});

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
    .select({ id: files.id, householdId: files.householdId, privateTo: files.privateTo, uploadedBy: files.uploadedBy, sha256: files.sha256, name: files.name, kind: files.kind, mime: files.mime, hint: files.hint, sharing: files.sharing, state: files.state, detection: files.detection, ocrConfirmed: files.ocrConfirmed, allTime: files.allTime, csvMapping: files.csvMapping })
    .from(files)
    .where(eq(files.id, fileId));
  // Kept as a document by the user: never parsed again unless they pick a parser.
  if (!file || file.state === "archived") return undefined;
  // Files stored before a kind was known (or before its parser existed) are classified again.
  const kind = reclassify(file.kind, file.name);
  if (kind !== file.kind) {
    await db(sql).update(files).set({ kind }).where(and(eq(files.id, fileId), eq(files.householdId, file.householdId)));
    file.kind = kind;
  }
  return file;
  });
  if (!file) return;
  // Held back only until it is read: the reading treats it as the shared upload it is.
  if (file.sharing === "pending") file.privateTo = null;
  if (file.kind === "camt053") return parseCamtFile(run, file);
  // A Revolut crypto export stored as a CSV before it had a parser is one now.
  let text = file.kind === "revolut_crypto_csv" || (file.kind === "csv" && !file.csvMapping) ? await blobs().get(file) : undefined;
  if (text && file.kind === "csv") {
    if (!isRevolutCryptoCsv(text)) text = undefined;
    else {
      file.kind = "revolut_crypto_csv";
      await run((sql) => db(sql).update(files).set({ kind: file.kind }).where(and(eq(files.id, fileId), eq(files.householdId, file.householdId))));
    }
  }
  if (file.kind === "csv") return parseCsvFile(run, file);
  if (file.kind === "xml") return holdFile(run, file, "XML, but not camt.053: no parser for it yet");
  // Text-layer PDFs never touch OCR. Photos and scanned PDFs use it when the engine is installed.
  // extractDocument turns OCR failures (crash, timeout, limits) into a note, which ends as a
  // 'review' parse. A file that cannot be read, or text extraction that throws, is NOT swallowed:
  // the job fails and is retried, and the file's existing statements and bookings are kept.
  // 2. Outside any transaction: reading the stored file, OCR and parsing can take minutes.
  const ex: Extracted = text ? { pdf: { pages: [], words: [] }, ocr: false } : await readOrFlag(file, extract);
  const { pdf, ocr } = ex;
  // "Read scans again": a document with its own text is left exactly as it is.
  if (scansOnly && !ocr && pdf.words.length) return;
  // A confirmed scan that cannot be read this time (engine missing, time limit) keeps its bookings.
  if (file.ocrConfirmed && !pdf.words.length && ex.note) throw new Error(ex.note);
  // A tax statement is known by its content, not by its name.
  const found = kindFor(file.kind, pdf);
  if (found !== file.kind) {
    await run((sql) => db(sql).update(files).set({ kind: found }).where(and(eq(files.id, fileId), eq(files.householdId, file.householdId))));
    file.kind = found;
  }
  let note = ex.note;
  const tooLong = pdf.pages.length > MAX_PDF_PAGES;
  if (tooLong) note ??= `${pdf.pages.length} pages; documents over ${MAX_PDF_PAGES} pages are not parsed`;
  // A scan of barcode sheets has no words but carries the XML.
  const readable = (!!text || pdf.words.length > 0 || !!pdf.ech) && !tooLong;
  // Every parser is asked. Without a clear answer the kind from the file name stands, as before:
  // the document's own totals gate whatever parser reads it.
  const detected = readable && !text ? detectAll({ name: file.name, mime: file.mime, pdf }) : [];
  // A parser the user picked wins over detection, also after a parser upgrade. Its checks still gate it.
  const forced = text ? undefined : userParser(file.detection);
  const routed: Route = forced
    ? { kind: forced.kind, candidates: [chosen(forced.id), ...detected.filter((d) => d.parser !== forced.id)] }
    : text ? { kind: file.kind, candidates: [] } : readable ? route(detected, file.hint) : { candidates: [] };
  // What a tax statement carries says what it is: no other parser's claim on its cover sheet counts.
  if (pdf.ech && !forced) (routed.kind = found), (routed.ambiguous = undefined);
  const kind = routed.kind ?? file.kind;
  if (routed.ambiguous) note = `more than one parser claims this document: ${routed.ambiguous.join(", ")}`;
  let r: ReturnType<typeof parseDoc>;
  try {
    r = text ? parseRevolutCryptoCsv(text, file.allTime) : readable && !routed.ambiguous ? parse(kind, pdf) : undefined;
  } catch (e) {
    // Misread OCR text can break a parser in ways clean text never does. That is a review parse
    // with a note, not a failed job that retries the same scan. A text PDF still fails loudly.
    // A parser the user picked for the wrong document is expected to fail: that is a review, too.
    if (!ocr && !forced) throw e;
    r = undefined;
    note = `${ocr ? "read by OCR; " : ""}the parser could not make sense of it: ${(e as Error).message}`.slice(0, 300);
  }

  // 3. A second short transaction writes everything; the reconcile, overlap and foreign-account decisions are made inside it.
  let confirmedAs: string | null = null;
  await run((sql) => db(sql).transaction(async (tx) => {
    await keepingUserData(tx, file, async () => {
    const hid = file.householdId;
    // Trades, fees and holdings without a depot number have no unique key: parses of one household
    // take turns, from before this file's rows are deleted until its new ones are committed.
    await tx.execute(q`select pg_advisory_xact_lock(hashtextextended(${`evidence|${hid}`}, 0))`);
    if (!(await stillWanted(tx, file))) return;
    // Before anything is stored: rows made from the file are as private as it is from the start.
    const release = !!forced && !isPersonal(forced.kind) && heldInDoubt(file.name, file.hint, detected);
    file.privateTo = await applySharing(tx, file, kind, maybePersonal(kind, routed, file.hint), { release, unread: ex.unread || !readable });
    const [f] = await tx.select({ confirmed: files.ocrConfirmed }).from(files).where(and(eq(files.id, fileId), eq(files.householdId, hid)));
    confirmedAs = f?.confirmed ?? null;
    const [booked] = await tx.select({ id: statements.id }).from(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, hid), eq(statements.viaOcr, true))).limit(1);
    // What did not move when an original replaced a scan stays listed on the original.
    const [last] = await tx.select({ summary: parses.summary }).from(parses).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid), eq(parses.current, true)));
    await tx.update(parses).set({ current: false }).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid)));
    // Nothing parsed, nothing to replace the rows with: what the file booked before stays. Except
    // that taking back a scan's confirmation removes its bookings, whatever this reading finds.
    if (r || (booked && !confirmedAs)) {
      // Rows in an account that is now private to somebody else stay as they are.
      const kept = await foreignAccountIds(tx, file);
      await tx.delete(transactions).where(and(eq(transactions.fileId, fileId), eq(transactions.householdId, hid), outside(transactions.accountId, kept)));
      await tx.delete(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, hid), outside(statements.accountId, kept)));
      await tx.delete(trades).where(and(eq(trades.fileId, fileId), eq(trades.householdId, hid)));
      await tx.delete(fees).where(and(eq(fees.fileId, fileId), eq(fees.householdId, hid)));
      await tx.delete(holdings).where(and(eq(holdings.fileId, fileId), eq(holdings.householdId, hid)));
    }
    const base = { fileId, householdId: file.householdId, parser: parserId(kind), parserVersion: versionOf(parserId(kind)), consentKeys: true };
    await tx.update(files).set({ kind }).where(and(eq(files.id, fileId), eq(files.householdId, hid)));
    const mark = (state: FileState) => setState(tx, file, state, { docType: routed.ambiguous ? null : docTypeFor(kind), detection: routed.candidates });
    // A scan that an original replaced stays marked so, however often it is read, while the original is booked.
    let replacedBy = (last?.summary as { replacedBy?: string } | undefined)?.replacedBy;
    if (replacedBy) {
      const [still] = await tx.select({ id: statements.id }).from(statements).where(and(eq(statements.fileId, replacedBy), eq(statements.householdId, hid), eq(statements.viaOcr, false))).limit(1);
      if (!still) replacedBy = undefined;
    }
    if (!r) {
      // A note, two claimants or a parser with nothing to read: a person must look. No parser at all: unrecognised.
      await mark(replacedBy || note || docTypeFor(kind) ? "review" : "unrecognised");
      await tx.insert(parses).values({ ...base, status: "review", pages: pdf.pages, ...(replacedBy ? { summary: { ocr: true, count: 0, replacedBy } } : {}), error: replacedBy ? SCAN_REPLACED : (note ?? (ocr ? "read by OCR; no parser for this document type yet" : "no parser for this document type yet")) });
      return;
    }
    if (ocr && (r.kind !== "account" || r.proof)) {
      // Card bills, proofs and evidence from a scan never create bookings, trades or holdings.
      await mark("review");
      await tx.insert(parses).values({ ...base, status: "review", checks: r.checks, pages: pdf.pages, summary: { kind: r.kind, ocr: true, count: 0, ...readAccount(r) }, error: OCR_NOT_BOOKED });
      return;
    }
    if (ocr && r.kind === "account") {
      // A scanned statement books only when it fills a gap and a person confirmed this very reading (scan.ts).
      // A scan books one statement: that of the only currency the document uses, under the document's checks.
      const parts = [r, ...(r.others ?? [])];
      const used = parts.filter((p) => !p.coverageOnly);
      const own1 = used.length === 1 ? used[0]! : r;
      const one: ParsedStatement = { ...own1, checks: r.checks, reconciled: r.reconciled, others: undefined };
      const unused = parts.filter((p) => p.coverageOnly && p !== own1).map((p) => ({ ...p, reconciled: r.reconciled }));
      const confirmed = readConfirmation(confirmedAs);
      const hash = scanHash(one);
      const same = confirmed?.hash === hash;
      // Several currencies on one scan would be left out without a word.
      const gate = await scanGate(tx, file, used.length > 1 ? { ...one, reconciled: false, checks: [...r.checks, check("a scan with one currency (upload the original to book several)", 1, used.length, "count")] } : one, booked || !same ? undefined : confirmed!.userId);
      // Booked before and read the same: the bookings stay, whatever has arrived since.
      const rebooks = !!booked && same && !gate.taken;
      const books = rebooks || (gate.bookable && same && (!gate.newAccount || confirmed!.newAccount));
      // What the document says of currencies it never used counts once the reading is confirmed.
      if (books) for (const part of [one, ...unused]) await storeStatement(tx, file, part, { viaOcr: true });
      const empty = books ? emptySections([one, ...unused]) : [];
      // A reading of the uploader's own private account is private from the start.
      const [own] = gate.taken ? [] : await tx.select({ privateTo: accounts.privateTo }).from(accounts).where(and(eq(accounts.householdId, hid), eq(accounts.number, normaliseAccount(one.account))));
      if (own?.privateTo) await followAccount(tx, file, own.privateTo);
      const replaced = !books && replacedBy ? replacedBy : undefined;
      const summary = gate.taken || replaced
        // The number is kept aside (never shown as booked): its owner is asked before this goes to a model.
        ? { kind: r.kind, ocr: true, count: 0, ...readAccount(r), ...(replaced ? { replacedBy: replaced } : {}) }
        : {
            account: one.account, ...currencyOf(one), kind: one.kind, ocr: true, proof: false, periodStart: one.periodStart, periodEnd: one.periodEnd, opening: one.opening, closing: one.closing,
            count: books ? one.txns.length : 0,
            ...(empty.length ? { empty } : {}),
            scan: { hash, bookable: books || gate.bookable, booked: books, newAccount: gate.newAccount, gapBefore: gate.gapBefore, gapAfter: gate.gapAfter, lines: scanLines(one) },
          };
      await mark(books ? "parsed" : "review");
      const error = books ? null : replaced ? SCAN_REPLACED : !gate.bookable ? SCAN_BLOCKED : confirmed && !same ? SCAN_CHANGED : SCAN_CONFIRM;
      await tx.insert(parses).values({ ...base, status: books ? "ok" : "review", checks: rebooks ? one.checks : gate.checks, pages: pdf.pages, summary, error });
      return;
    }
    const status = r.reconciled ? "ok" : "review";
    if (r.kind === "evidence") {
      // It is as private as the account it names, as a statement is: a housemate's stores nothing.
      const owners = r.account ? await privateOwners(tx, hid, r.account) : [];
      const taken = owners.some((o) => o !== file.uploadedBy && o !== file.privateTo);
      if (!taken && owners.length && !file.privateTo) {
        file.privateTo = owners[0]!;
        await followAccount(tx, file, owners[0]!);
      }
      await mark(r.reconciled && !taken ? "parsed" : "review");
      // Its cash movement is already a statement booking: store the detail, never a booking.
      await tx.insert(parses).values({
        ...base,
        status: taken ? "review" : status,
        checks: taken ? [...r.checks, accountRegistered()] : r.checks,
        pages: pdf.pages,
        summary: { kind: "evidence", doc: r.doc, account: r.account ?? null, date: r.date ?? null, periodEnd: r.date ?? null, fields: r.fields, boxes: r.boxes, count: 0, ...readAccount(r) },
      });
      // A document that does not reconcile may be misread, or read by the wrong parser: no rows from it.
      if (!r.reconciled || taken) return;
      await storeEvidence(tx, file, r);
      return;
    }
    // A booking confirmation duplicates a statement row and is kept as evidence only. A document
    // that does not reconcile creates no account, statement or booking: it waits in review.
    const books = mayBook(r);
    // A bank account may arrive twice (PDF and camt.053); card bills have one source.
    // A number that is another member's private account stores nothing and says only that it is taken.
    const taken = books && (await foreignAccount(tx, file, r.account));
    // One statement per currency of the document; the first's checks and verdict are the whole file's.
    const parts: ParsedStatement[] = [r, ...(r.others ?? []).map((o) => ({ ...o, reconciled: r.reconciled }))];
    const label = (p: ParsedStatement, c: Check) => (parts.length > 1 ? { ...c, name: `${p.currency ?? "CHF"}: ${c.name}` } : c);
    const added: Check[] = [];
    if (taken) added.push(accountRegistered());
    const blockedBy: string[] = [];
    let held: string[] = [];
    const storable: { part: ParsedStatement; covered: string[] }[] = [];
    for (const part of books && !taken ? parts : []) {
      // Nothing to count twice and no scan to replace.
      if (part.coverageOnly) {
        storable.push({ part, covered: [] });
        continue;
      }
      const cover = part.kind === "account"
        ? await coverageOf(tx, file.householdId, part.account, part.currency ?? "CHF", { start: part.periodStart, end: part.periodEnd, opening: part.opening, closing: part.closing, kind: file.kind }, fileId, viewerOf(file))
        : undefined;
      // Scans of the period are replaced by this original, or keep it in review (RFC 0009).
      const scans = part.kind === "account" ? await scansUnder(tx, hid, part, fileId, viewerOf(file)) : undefined;
      // A text PDF may be a scan with a text layer of its own: it takes a scan's place only when a person says so.
      let waits: string[] = [];
      if (scans?.check.ok && (cover?.ok ?? true) && scans.covered.length) {
        const [own] = await tx.select({ privateTo: accounts.privateTo }).from(accounts).where(and(eq(accounts.householdId, hid), eq(accounts.number, normaliseAccount(part.account))));
        const allowed = !!replace && scans.covered.every((id) => replace.scans.includes(id)) && (!own?.privateTo || own.privateTo === replace.userId);
        if (!allowed) {
          waits = scans.covered;
          held = [...new Set([...held, ...waits])];
          if (own?.privateTo) await followAccount(tx, file, own.privateTo);
        }
      }
      if (cover) added.push(label(part, cover));
      if (scans && !scans.check.ok) added.push(label(part, scans.check));
      blockedBy.push(...(scans?.partial ?? []));
      if ((cover?.ok ?? true) && (scans?.check.ok ?? true) && !waits.length) storable.push({ part, covered: scans?.covered ?? [] });
    }
    if (held.length) added.push(check("replacing the bookings from a scan is confirmed", 1, 0, "count"));
    const unmoved: Unmoved[] = [];
    for (const { part, covered } of storable) unmoved.push(...(await replaceScans(tx, hid, covered, fileId, () => storeStatement(tx, file, part))));
    const checks = [...r.checks, ...added];
    const listed = [...((last?.summary as { unmoved?: unknown[] } | undefined)?.unmoved ?? []), ...unmoved];
    const addedOk = added.every((c) => c.ok);
    await mark(r.reconciled && addedOk ? "parsed" : "review");
    const shown = parts.find((p) => !p.coverageOnly) ?? r;
    // Kept for an account of that number and currency that is only opened later (statements.ts).
    const empty = books && !taken && r.kind === "account" ? emptySections(parts) : [];
    await tx.insert(parses).values({
      ...base,
      status: addedOk ? status : "review",
      checks,
      pages: pdf.pages,
      error: held.length ? SCAN_REPLACE : null,
      summary: {
        ...(held.length ? { replaces: held } : {}),
        account: r.account, ...currencyOf(shown), kind: r.kind, proof: !!r.proof, periodStart: r.periodStart, periodEnd: r.periodEnd, opening: shown.opening, closing: shown.closing, count: parts.reduce((n, p) => n + p.txns.length, 0),
        ...(empty.length ? { empty } : {}),
        ...(blockedBy.length ? { blockedBy } : {}),
        ...(listed.length ? { unmoved: listed } : {}),
      },
    });
    });
    // A confirmation that did not book is spent: the next booking needs a person again.
    if (confirmedAs) {
      const [kept] = await tx.select({ id: statements.id }).from(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, file.householdId), eq(statements.viaOcr, true))).limit(1);
      if (!kept) await tx.update(files).set({ ocrConfirmed: null }).where(and(eq(files.id, fileId), eq(files.householdId, file.householdId), eq(files.ocrConfirmed, confirmedAs)));
    }
    // New lines may confirm phone events, and lines that went leave them unconfirmed again.
    await settle(tx, file.householdId);
  }));
}

/**
 * Trades and holdings, never counted twice for anybody (fees differ, see below). Two rows are kept
 * apart only when both name a depot and the numbers differ, or neither is visible to the same person (two members'
 * private documents). Otherwise the row already stored wins. Without a number, a trade is the same
 * row when its content is, a holding when date and security are.
 *
 * A new shared row is compared with every row of the household, private ones included: their owner
 * would see both. A new private row is compared with shared rows and its owner's. A skip says
 * nothing to the uploader. A numbered row replaces the unnumbered one of identical content in the
 * same scope, but only when no row of its depot exists anywhere in the household, so the insert
 * that follows cannot fail and leave nothing behind.
 */
async function storeEvidence(tx: Parameters<typeof coverageOf>[0], file: FileRow, r: ParsedEvidence) {
  const hid = file.householdId;
  const account = r.account ?? null;
  const own = { householdId: hid, privateTo: file.privateTo, fileId: file.id, account };

  type Table = typeof trades | typeof fees | typeof holdings;
  /** The rows somebody who sees the new one may see too. */
  const comparable = (table: Table) => (file.privateTo ? visibleTo(table, hid, file.privateTo) : eq(table.householdId, hid));
  const exists = async (table: Table, where: SQL) => (await tx.select({ id: table.id }).from(table).where(where).limit(1)).length > 0;

  /**
   * Whether the trade or holding is already stored, after replacing an unnumbered one. `content`
   * matches an identical row, `position` the rows that are the same when a number is missing or both
   * name this depot.
   */
  const stored = async (table: typeof trades | typeof holdings, content: SQL, position: SQL = content, depot: string | null = account) => {
    if (!depot) return exists(table, and(comparable(table), position)!);
    if (await exists(table, and(eq(table.householdId, hid), sameDepot(table.account, depot), position)!)) return true;
    const scope = file.privateTo ? eq(table.privateTo, file.privateTo) : isNull(table.privateTo);
    await tx.delete(table).where(and(eq(table.householdId, hid), scope, isNull(table.account), content));
    return exists(table, and(comparable(table), isNull(table.account), position)!);
  };

  // A crypto export's rows are all kept, file by file, and counted once when read (crypto-export.ts):
  // deleting or unticking one export then leaves what the others hold.
  const perFile = r.doc === "revolut_crypto_csv";
  for (const t of r.trades) {
    const dedupeKey = tradeKey(t);
    if (!perFile && (await stored(trades, eq(trades.dedupeKey, dedupeKey)))) continue;
    await tx
      .insert(trades)
      .values({
        ...own,
        kind: t.kind,
        tradeDate: t.date,
        isin: t.isin ?? null,
        name: t.name ?? null,
        currency: t.currency ?? "CHF",
        units: t.exactUnits ?? (t.units == null ? null : String(t.units)),
        price: t.exactPrice ?? (t.price == null ? null : String(t.price)),
        gross: BigInt(t.gross),
        commission: BigInt(t.commission),
        tax: BigInt(t.tax),
        total: BigInt(t.total),
        box: t.box ?? null,
        dedupeKey,
      })
      .onConflictDoNothing();
  }
  // Fees are a separate ledger: the cash is already a statement booking, so no booking is made here.
  // Only reconciled documents write fees; the key is the document's, not the file's.
  for (const f of feeRows(r)) {
    // Unlike trades, a numbered and an unnumbered fee of the same key are both kept, so that they
    // can be flagged as a possible duplicate. Each only meets its own kind.
    const same = account
      ? and(eq(fees.householdId, hid), eq(fees.dedupeKey, f.dedupeKey))!
      : and(comparable(fees), isNull(fees.account), eq(fees.dedupeKey, f.dedupeKey))!;
    if (!perFile && (await exists(fees, same))) continue;
    await tx
      .insert(fees)
      .values({ ...own, kind: f.kind, feeDate: f.date, isin: f.isin ?? null, currency: f.currency ?? "CHF", amount: BigInt(f.amount), dedupeKey: f.dedupeKey })
      .onConflictDoNothing();
  }
  for (const h of r.holdings) {
    // A tax statement and a bank's own statement never meet: both are kept (holdings.ts counts one).
    const source = r.taxStatement ? "tax" : "statement";
    const position = and(eq(holdings.asOf, h.date), eq(holdings.isin, h.isin), eq(holdings.source, source))!;
    const content = and(position, eq(holdings.units, String(h.units)), eq(holdings.value, BigInt(h.value)))!;
    const depot = h.account ?? account;
    if (await stored(holdings, content, position, depot)) continue;
    await tx
      .insert(holdings)
      .values({ ...own, account: depot, source, asOf: h.date, isin: h.isin, name: h.name, currency: h.currency, units: String(h.units), price: String(h.price), value: BigInt(h.value), box: h.box ?? null })
      .onConflictDoNothing();
  }
  // Quantities without a value (a crypto export): the newest export's count (routes/prices.ts).
  for (const h of r.quantities ?? []) {
    await tx
      .insert(holdings)
      .values({ ...own, source: "export", asOf: h.date, isin: h.isin, name: h.name, currency: "CHF", units: h.units })
      .onConflictDoNothing();
  }
  // Followed so that a price source can value them. Not for a private file: the list of followed
  // coins is the household's.
  if (r.quantities?.length && !file.privateTo) {
    await tx.insert(priceStatus).values(r.quantities.map((h) => ({ householdId: hid, instrument: h.isin }))).onConflictDoNothing();
  }
}

interface FileRow {
  id: string;
  householdId: string;
  privateTo: string | null;
  uploadedBy: string | null;
  sha256: string;
  detection: unknown;
}

/** A stored document that waits for a parser: listed in the review inbox with the reason, never dropped. */
async function holdFile(run: Run, file: FileRow, reason: string) {
  await run((sql) => db(sql).transaction(async (tx) => {
    if (!(await stillWanted(tx, file))) return;
    await tx.update(parses).set({ current: false }).where(and(eq(parses.fileId, file.id), eq(parses.householdId, file.householdId)));
    await tx.insert(parses).values({ fileId: file.id, householdId: file.householdId, parser: "xml", parserVersion: versionOf("xml"), consentKeys: true, status: "review", checks: [], pages: [], summary: {}, error: reason });
    await setState(tx, file, "held");
  }));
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
    await keepingUserData(tx, file, async () => {
    const hid = file.householdId;
    if (!(await stillWanted(tx, file))) return;
    const [last] = await tx.select({ summary: parses.summary }).from(parses).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid), eq(parses.current, true)));
    await tx.update(parses).set({ current: false }).where(and(eq(parses.fileId, fileId), eq(parses.householdId, hid)));
    if (!error) {
      const kept = await foreignAccountIds(tx, file);
      await tx.delete(transactions).where(and(eq(transactions.fileId, fileId), eq(transactions.householdId, hid), outside(transactions.accountId, kept)));
      await tx.delete(statements).where(and(eq(statements.fileId, fileId), eq(statements.householdId, hid), outside(statements.accountId, kept)));
    }
    const perStmt: Check[][] = [];
    const blockedBy: string[] = [];
    const unmoved: unknown[] = [...((last?.summary as { unmoved?: unknown[] } | undefined)?.unmoved ?? [])];
    for (const s of stmts) {
      // A statement that fails its own balances, or whose period is already booked, creates no bookings.
      const taken = !!s.account && (await foreignAccount(tx, file, s.account));
      const cover = taken ? accountRegistered() : s.account ? await coverageOf(tx, file.householdId, s.account, s.currency ?? "CHF", { start: s.periodStart, end: s.periodEnd, opening: s.opening, closing: s.closing, kind: "camt053" }, fileId, viewerOf(file)) : undefined;
      const scans = s.reconciled && !taken && s.account ? await scansUnder(tx, hid, s, fileId, viewerOf(file)) : undefined;
      perStmt.push([...s.checks, ...(cover ? [cover] : []), ...(scans && !scans.check.ok ? [scans.check] : [])]);
      blockedBy.push(...(scans?.partial ?? []));
      if (s.reconciled && cover?.ok && (scans?.check.ok ?? true)) unmoved.push(...(await replaceScans(tx, hid, scans?.covered ?? [], fileId, () => storeStatement(tx, file, s))));
    }
    const checks = labelChecks(stmts, perStmt);
    const ok = !error && stmts.length > 0 && stmts.every((s) => s.reconciled) && checks.every((c) => c.ok);
    const first = stmts[0];
    // The figures shown are one account's: balances of another account or currency would not belong together.
    const last1 = stmts.findLast((s) => s.account === first?.account && s.currency === first?.currency);
    await setState(tx, file, ok ? "parsed" : "review");
    await tx.insert(parses).values({
      fileId,
      householdId: file.householdId,
      parser: "camt053",
      parserVersion: versionOf("camt053"),
      consentKeys: true,
      status: ok ? "ok" : error ? "failed" : "review",
      checks,
      pages: [],
      summary: { account: first?.account ?? "", ...currencyOf(first), kind: "account", proof: false, periodStart: first?.periodStart, periodEnd: last1?.periodEnd, opening: first?.opening ?? 0, closing: last1?.closing ?? 0, count: stmts.reduce((n, s) => n + s.txns.length, 0), statements: stmts.length, accounts: stmts.flatMap((s) => (s.account ? [s.account] : [])), ...(blockedBy.length ? { blockedBy } : {}), ...(unmoved.length ? { unmoved } : {}) },
      error,
    });
    });
    await settle(tx, file.householdId);
  }));
}
