/** Writes a result next to the input. All files or none; nothing is overwritten. */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { extractWords, type PdfText } from "../pdf";
import { drawPdf } from "../synthetic-pdf";
import { anonymise, AnonymiseError, pdfParser, type Anonymised } from "./index";

export async function anonymiseFile(path: string, parserId: string, opts: { pdf?: boolean; seed?: number } = {}): Promise<Anonymised & { files: string[] }> {
  pdfParser(parserId); // before reading: a CSV or XML file should hear why, not "cannot read"
  let text: PdfText;
  try {
    text = await extractWords(new Uint8Array(await Bun.file(path).arrayBuffer()));
  } catch {
    throw new AnonymiseError("cannot read the input as a PDF");
  }
  const result = anonymise(text, parserId, opts.seed);
  // Named after the parser, not the input: statement file names carry account numbers.
  const base = join(dirname(path), `${parserId}.anonymised`);
  const outputs: [string, string | Uint8Array][] = [
    [`${base}.words.json`, `${JSON.stringify(result.fixture, null, 2)}\n`],
    [`${base}.expected.json`, `${JSON.stringify(result.expected, null, 2)}\n`],
  ];
  if (opts.pdf) outputs.push([`${base}.pdf`, drawPdf(result.fixture)]);
  if (outputs.some(([f]) => existsSync(f))) throw new AnonymiseError(`${parserId}.anonymised.* already exists next to the input; move it away first`);
  const written: string[] = [];
  try {
    for (const [file, data] of outputs) {
      writeFileSync(file, data, { flag: "wx" });
      written.push(file);
    }
  } catch {
    for (const f of written) rmSync(f, { force: true });
    throw new AnonymiseError("could not write the output");
  }
  return { ...result, files: written };
}
