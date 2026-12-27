// Parse every supported PDF in a directory and report its checks:
// `bun scripts/check.ts <dir> [-v]`. Statements report bookings; evidence
// documents (fund, interest, payment confirmations) report trades and holdings.
import { readdir } from "node:fs/promises";
import { extractDocument } from "../src/ocr";
import { kindFor, kindFromName, parse } from "../src/parsers";

const dir = process.argv[2]!;
const verbose = process.argv.includes("-v");
const stats: Record<string, { ok: number; bad: number; txns: number; trades: number; holdings: number }> = {};
for (const f of (await readdir(dir)).sort()) {
  // As the worker reads it: an e-tax statement's XML comes from the attachment or the barcode sheets.
  const { pdf } = await extractDocument(new Uint8Array(await Bun.file(`${dir}/${f}`).arrayBuffer()), "application/pdf");
  const kind = kindFor(kindFromName(f), pdf);
  const r = parse(kind, pdf);
  if (!r) continue;
  const key = r.kind === "evidence" ? r.doc : kind;
  const s = (stats[key] ??= { ok: 0, bad: 0, txns: 0, trades: 0, holdings: 0 });
  s.txns += r.txns.length + (r.kind === "evidence" ? 0 : (r.others ?? []).reduce((n, o) => n + o.txns.length, 0));
  if (r.kind === "evidence") {
    s.trades += r.trades.length;
    s.holdings += r.holdings.length;
  }
  if (r.reconciled) s.ok++;
  else {
    s.bad++;
    const fails = r.checks.filter((c) => !c.ok).map((c) => `${c.name}: want ${c.expected} got ${c.actual}`);
    console.log("FAIL", f.slice(0, 44), fails.join("; "));
  }
  if (!verbose) continue;
  if (r.kind === "evidence") {
    console.log(" ", r.doc, r.date, JSON.stringify(r.fields));
    for (const t of r.trades) console.log("   ", t.kind, t.date, t.isin, t.units, t.price, t.gross, t.commission, t.tax, t.total);
    for (const h of r.holdings) console.log("   ", "holding", h.date, h.isin, h.units, h.price, h.value);
  } else {
    for (const t of [r, ...(r.others ?? [])].flatMap((s) => s.txns)) console.log(" ", t.date, (t.amount / 100).toFixed(2), t.currency, t.text, t.categoryHint ?? "");
  }
}
console.log(stats);
