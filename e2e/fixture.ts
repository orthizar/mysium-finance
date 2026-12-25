// Writes the statement the smoke test uploads: an invented PostFinance account statement (core's
// generator, so it reconciles), padded past 10 MB, and the totals it was built from.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GENERATORS } from "../packages/core/src/synth";
import { drawPdf } from "../packages/core/src/synthetic-pdf";

const out = process.argv[2]!;
const [doc] = GENERATORS["postfinance.rep"]!({ seed: 7, months: 1 });
const pdf = new TextDecoder().decode(drawPdf(doc!.pdf)); // ASCII, so string offsets are byte offsets

// Uploads over 10 MB once failed in the web tier. Comment lines before the xref table add the
// weight without changing the document; only the table's own offset moves.
const padding = `%${"x".repeat(1022)}\n`.repeat(11 * 1024);
const at = pdf.indexOf("\nxref\n") + 1;
const padded = (pdf.slice(0, at) + padding + pdf.slice(at)).replace(/startxref\n\d+/, `startxref\n${at + padding.length}`);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, doc!.name), padded);
writeFileSync(join(out, "statement.json"), JSON.stringify({ name: doc!.name, ...doc!.totals }));
console.log(doc!.name, padded.length, JSON.stringify(doc!.totals));
