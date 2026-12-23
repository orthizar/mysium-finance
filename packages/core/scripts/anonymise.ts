// PDFs only (not camt.053 or CSV). Turn your own document into a shareable fixture, locally and offline:
// `bun scripts/anonymise.ts <file.pdf> --parser <id> [--pdf]`. Writes next to the input, or nothing.
import { basename } from "node:path";
import { AnonymiseError } from "../src/anonymise";
import { anonymiseFile } from "../src/anonymise/write";
import { wordLines } from "../src/pdf";

const args = process.argv.slice(2);
const at = args.indexOf("--parser");
const parser = at >= 0 ? args[at + 1] : undefined;
const file = args.find((a, i) => !a.startsWith("--") && (at < 0 || i !== at + 1));
if (!file || !parser) {
  console.error("usage: bun scripts/anonymise.ts <file.pdf> --parser <id> [--pdf]\nPDFs only: camt.053 XML and CSV exports cannot be anonymised.");
  process.exit(2);
}
try {
  const r = await anonymiseFile(file, parser, { pdf: args.includes("--pdf") });
  for (const l of wordLines(r.fixture.words)) console.log(l.map((w) => w.text).join("  "));
  console.log(`\n${r.summary.replaced} values replaced, ${r.summary.kept} boilerplate tokens kept.`);
  console.log(`Wrote next to the input:\n  ${r.files.map((f) => basename(f)).join("\n  ")}`);
  console.log("Read every line above before you share it. Anything personal left over is a bug: report it, do not commit.");
} catch (e) {
  console.error(e instanceof AnonymiseError ? `Nothing written: ${e.message}` : "Nothing written: unexpected error");
  process.exit(1);
}
