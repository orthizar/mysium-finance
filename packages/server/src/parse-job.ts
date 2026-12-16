import { counterparty, extractWords, feesOf, parse, PARSER_VERSION, type Sql } from "@finance/core";
import { feeKey } from "./fee-key";
import { pathOf } from "./store";

/** Parse one stored file and replace its statement and bookings. Idempotent. */
export async function parseFile(sql: Sql, fileId: string) {
  const [file] = await sql`select id, owner, sha256, kind, mime from files where id = ${fileId}`;
  if (!file) return;
  if (file.mime !== "application/pdf") return; // receipts arrive with the inference step
  const pdf = await extractWords(new Uint8Array(await Bun.file(pathOf(file.sha256)).arrayBuffer()));
  const r = parse(file.kind, pdf);

  await sql.begin(async (tx) => {
    await tx`update parses set current = false where file_id = ${fileId}`;
    await tx`delete from transactions where file_id = ${fileId}`;
    await tx`delete from statements where file_id = ${fileId}`;
    await tx`delete from trades where file_id = ${fileId}`;
    await tx`delete from fees where file_id = ${fileId}`;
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
      const [acct] = r.account ? await tx`select id from accounts where owner = ${file.owner} and number = ${r.account}` : [];
      for (const t of r.trades) {
        const key = [t.kind, t.date, t.isin ?? "", t.units ?? "", t.total].join("|");
        await tx`insert into trades (owner, file_id, kind, trade_date, isin, name, units, price, gross, commission, tax, total, box, dedupe_key)
                 values (${file.owner}, ${fileId}, ${t.kind}, ${t.date}, ${t.isin ?? null}, ${t.name ?? null}, ${t.units ?? null}, ${t.price ?? null},
                   ${t.gross}, ${t.commission}, ${t.tax}, ${t.total}, ${t.box ? tx.json(t.box as never) : null}, ${key})
                 on conflict (owner, dedupe_key) do nothing`;
        // Fees are a separate ledger: the cash is already a statement booking, so no booking is made here.
        // Only reconciled documents write fees; the key carries the account, not the file, so a re-scan of the same document does not add its fees twice.
        for (const f of r.reconciled ? feesOf(t) : []) {
          await tx`insert into fees (owner, file_id, account_id, kind, fee_date, isin, amount, dedupe_key)
                   values (${file.owner}, ${fileId}, ${acct?.id ?? null}, ${f.kind}, ${f.date}, ${f.isin ?? null}, ${f.amount}, ${feeKey(r.account, key, f.kind)})
                   on conflict (owner, dedupe_key) do nothing`;
        }
      }
      for (const h of r.holdings) {
        await tx`insert into holdings (owner, file_id, as_of, isin, name, currency, units, price, value, box)
                 values (${file.owner}, ${fileId}, ${h.date}, ${h.isin}, ${h.name}, ${h.currency}, ${h.units}, ${h.price}, ${h.value},
                   ${h.box ? tx.json(h.box as never) : null})
                 on conflict (owner, as_of, isin) do nothing`;
      }
      return;
    }
    await tx`insert into parses (file_id, parser, parser_version, status, checks, pages, summary)
             values (${fileId}, ${file.kind}, ${PARSER_VERSION}, ${status}, ${tx.json(r.checks as never)}, ${tx.json(pdf.pages)},
                     ${tx.json({ account: r.account, kind: r.kind, proof: !!r.proof, periodStart: r.periodStart, periodEnd: r.periodEnd, opening: r.opening, closing: r.closing, count: r.txns.length })})`;
    // A booking confirmation duplicates a statement row; it is kept as evidence only.
    if (r.proof || !r.account) return;
    const [acct] = await tx`
      insert into accounts (owner, kind, number) values (${file.owner}, ${r.kind}, ${r.account})
      on conflict (owner, number) do update set kind = excluded.kind returning id`;
    await tx`insert into statements (owner, account_id, file_id, period_start, period_end, opening, closing, reconciled)
             values (${file.owner}, ${acct!.id}, ${fileId}, ${r.periodStart ?? null}, ${r.periodEnd ?? null}, ${r.opening}, ${r.closing}, ${r.reconciled})`;
    const seen = new Map<string, number>();
    for (const t of r.txns) {
      const base = [r.account, t.date, t.amount, t.text.toLowerCase().replace(/\s+/g, " ")].join("|");
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      await tx`insert into transactions (owner, account_id, file_id, booking_date, value_date, purchase_date, amount, text, details,
                 counterparty, category_hint, fx, boxes, dedupe_key)
               values (${file.owner}, ${acct!.id}, ${fileId}, ${t.date}, ${t.valueDate ?? null}, ${t.purchaseDate ?? null}, ${t.amount}, ${t.text},
                 ${t.details}, ${counterparty(t.text, t.details)}, ${t.categoryHint ?? null}, ${t.foreign ? tx.json(t.foreign) : null},
                 ${tx.json(t.boxes as never)}, ${base + "|" + n})
               on conflict (owner, dedupe_key) do nothing`;
    }
  });
}
