import { counterparty, extractWords, parse, parseCamt053, PARSER_VERSION, type Check, type ParsedStatement, type Sql } from "@finance/core";
import { coverage, labelChecks, type Stored } from "./statements";
import { pathOf } from "./store";

/** Parse one stored file and replace its statement and bookings. Idempotent. */
export async function parseFile(sql: Sql, fileId: string) {
  const [file] = await sql`select id, owner, sha256, kind, mime from files where id = ${fileId}`;
  if (!file) return;
  if (file.kind === "camt053") return parseCamtFile(sql, file as FileRow);
  if (file.mime !== "application/pdf") return; // receipts arrive with the inference step
  const pdf = await extractWords(new Uint8Array(await Bun.file(pathOf(file.sha256)).arrayBuffer()));
  const r = parse(file.kind, pdf);

  await sql.begin(async (tx) => {
    await tx`update parses set current = false where file_id = ${fileId}`;
    await tx`delete from transactions where file_id = ${fileId}`;
    await tx`delete from statements where file_id = ${fileId}`;
    await tx`delete from trades where file_id = ${fileId}`;
    await tx`delete from holdings where file_id = ${fileId}`;
    if (!r) {
      await tx`insert into parses (file_id, parser, parser_version, status, pages, error)
               values (${fileId}, ${file.kind}, ${PARSER_VERSION}, 'review', ${tx.json(pdf.pages)}, 'no parser for this document type yet')`;
      return;
    }
    const status = r.reconciled ? "ok" : "review";
    if (r.kind === "evidence") {
      // Its cash movement is already a statement booking: store the detail, never a booking.
      await tx`insert into parses (file_id, parser, parser_version, status, checks, pages, summary)
               values (${fileId}, ${file.kind}, ${PARSER_VERSION}, ${status}, ${tx.json(r.checks as never)}, ${tx.json(pdf.pages)},
                       ${tx.json({ kind: "evidence", doc: r.doc, date: r.date ?? null, periodEnd: r.date ?? null, fields: r.fields, boxes: r.boxes, count: 0 } as never)})`;
      for (const t of r.trades) {
        const key = [t.kind, t.date, t.isin ?? "", t.units ?? "", t.total].join("|");
        await tx`insert into trades (owner, file_id, kind, trade_date, isin, name, units, price, gross, commission, tax, total, box, dedupe_key)
                 values (${file.owner}, ${fileId}, ${t.kind}, ${t.date}, ${t.isin ?? null}, ${t.name ?? null}, ${t.units ?? null}, ${t.price ?? null},
                   ${t.gross}, ${t.commission}, ${t.tax}, ${t.total}, ${t.box ? tx.json(t.box as never) : null}, ${key})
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
    // A booking confirmation duplicates a statement row; it is kept as evidence only.
    const books = !r.proof && !!r.account;
    // A bank account may arrive twice (PDF and camt.053); card bills have one source.
    const cover = books && r.kind === "account" ? await coverageOf(tx as unknown as Sql, file.owner, r, file.kind) : undefined;
    const checks = cover ? [...r.checks, cover] : r.checks;
    await tx`insert into parses (file_id, parser, parser_version, status, checks, pages, summary)
             values (${fileId}, ${file.kind}, ${PARSER_VERSION}, ${cover && !cover.ok ? "review" : status}, ${tx.json(checks as never)}, ${tx.json(pdf.pages)},
                     ${tx.json({ account: r.account, kind: r.kind, proof: !!r.proof, periodStart: r.periodStart, periodEnd: r.periodEnd, opening: r.opening, closing: r.closing, count: r.txns.length })})`;
    if (books && (cover?.ok ?? true)) await storeStatement(tx as unknown as Sql, file.owner, fileId, r);
  });
}

/**
 * Whether the account already has a statement overlapping this one's period that the
 * per-booking dedupe key cannot see (see `coverage`: a camt.053 against anything, a PDF against
 * a camt.053).
 * The caller has deleted this file's own statements; the advisory lock serialises parses of
 * the same account so two files cannot both pass.
 */
async function coverageOf(tx: Sql, owner: string, r: ParsedStatement, kind: string): Promise<Check> {
  await tx`select pg_advisory_xact_lock(hashtextextended(${`statement|${owner}|${r.account}`}, 0))`;
  const rows = await tx`select s.period_start::text as start, s.period_end::text as "end", s.opening::text as opening, s.closing::text as closing, f.kind
                        from statements s join accounts a on a.id = s.account_id join files f on f.id = s.file_id
                        where s.owner = ${owner} and a.number = ${r.account}`;
  return coverage({ start: r.periodStart, end: r.periodEnd, opening: r.opening, closing: r.closing, kind }, (rows as unknown as (Omit<Stored, "opening" | "closing"> & { opening: string; closing: string })[]).map((x) => ({ ...x, opening: Number(x.opening), closing: Number(x.closing) })));
}

interface FileRow {
  id: string;
  owner: string;
  sha256: string;
}

/** Insert a statement with its bookings; shared by the PDF and XML parsers. */
async function storeStatement(tx: Sql, owner: string, fileId: string, r: ParsedStatement) {
  const [acct] = await tx`
    insert into accounts (owner, kind, number) values (${owner}, ${r.kind}, ${r.account})
    on conflict (owner, number) do update set kind = excluded.kind returning id`;
  await tx`insert into statements (owner, account_id, file_id, period_start, period_end, opening, closing, reconciled)
           values (${owner}, ${acct!.id}, ${fileId}, ${r.periodStart ?? null}, ${r.periodEnd ?? null}, ${r.opening}, ${r.closing}, ${r.reconciled})`;
  const seen = new Map<string, number>();
  for (const t of r.txns) {
    const base = [r.account, t.date, t.amount, t.text.toLowerCase().replace(/\s+/g, " ")].join("|");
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
      const cover = s.account ? await coverageOf(tx as unknown as Sql, file.owner, s, "camt053") : undefined;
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
