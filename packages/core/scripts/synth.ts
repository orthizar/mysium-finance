// Invented documents for a parser: `bun scripts/synth.ts <parser> [--months 12] [--seed 7] [--out dir]`.
// Writes <case>.words.json, <case>.expected.json (the layout of a parser's fixtures/) and <case>.pdf.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parse } from "../src/parsers";
import { GENERATORS } from "../src/synth";
import { drawPdf } from "../src/synthetic-pdf";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { months: { type: "string", default: "1" }, seed: { type: "string", default: "1" }, out: { type: "string", default: "synth-out" } },
});
const id = positionals[0] ?? "";
const months = Number(values.months);
const seed = Number(values.seed);
if (!GENERATORS[id] || !Number.isInteger(months) || months < 1 || months > 120 || !Number.isInteger(seed)) {
  console.error(`usage: bun scripts/synth.ts <${Object.keys(GENERATORS).join("|")}> [--months 1..120] [--seed n] [--out dir]`);
  process.exit(2);
}
mkdirSync(values.out, { recursive: true });
for (const doc of GENERATORS[id]({ seed, months })) {
  const expected = parse(id.split(".")[1]!, doc.pdf)!;
  if (!expected.reconciled) throw new Error(`${doc.id} does not reconcile: generator or parser bug`);
  const base = join(values.out, doc.id);
  const fixture = { synthetic: true, generator: "synth@1", parser: id, name: doc.name, pages: doc.pdf.pages, words: doc.pdf.words };
  writeFileSync(`${base}.words.json`, `${JSON.stringify(fixture, null, 2)}\n`);
  writeFileSync(`${base}.expected.json`, `${JSON.stringify(expected, null, 2)}\n`);
  writeFileSync(`${base}.pdf`, drawPdf(doc.pdf));
  console.log(base, JSON.stringify(doc.totals));
}
