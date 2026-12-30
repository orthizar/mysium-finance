/** Runs every registered parser's fixtures (RFC 0005). See CONTRIBUTING.md, "Adding a parser". */
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { PdfText } from "../pdf";
import { detect, parse, parseCamt053, parseCsv, parseRevolutCryptoCsv, registry } from "./index";

for (const p of registry) {
  const dir = new URL(`./${p.id.replace(".", "/")}/`, import.meta.url).pathname;
  // A text document's fixture holds its content as `data` (and, for CSV, the mapping).
  const kind = p.input === "text" ? "input" : "words";
  const fixtures = existsSync(`${dir}fixtures`)
    ? readdirSync(`${dir}fixtures`).filter((f) => f.endsWith(`.${kind}.json`)).map((f) => f.slice(0, -`.${kind}.json`.length))
    : [];

  test(`${p.id}: has a README, a reconciling and a broken fixture`, () => {
    expect(existsSync(`${dir}README.md`)).toBe(true);
    expect(fixtures.some((f) => !f.endsWith(".broken"))).toBe(true);
    expect(fixtures.some((f) => f.endsWith(".broken"))).toBe(true);
  });

  for (const f of fixtures) {
    test(`${p.id}: ${f}`, () => {
      const read = (suffix: string) => JSON.parse(readFileSync(`${dir}fixtures/${f}.${suffix}.json`, "utf8"));
      const input = read(kind);
      expect(input).toMatchObject({ synthetic: true, parser: p.id });
      const pdf: PdfText | undefined = p.input === "text" ? undefined : { pages: input.pages, words: input.words, ech: input.ech };
      const doc = { name: input.name, mime: input.mime ?? "application/pdf", pdf, data: input.data };
      expect(detect(doc)).toMatchObject({ parser: { id: p.id }, confidence: p.id === "csv" ? 0.6 : 0.9 });

      const results = p.id === "camt053" ? parseCamt053(input.data) : p.id === "csv" ? [parseCsv(input.data, input.mapping)] : p.id === "revolut.crypto_csv" ? [parseRevolutCryptoCsv(input.data, input.allTime)] : [parse(p.kind, pdf!)!];
      // Through JSON, as stored: absent and undefined are the same. Text fixtures expect a list.
      expect(JSON.parse(JSON.stringify(p.id === "camt053" || p.id === "csv" ? results : results[0]))).toEqual(read("expected"));
      expect(results.every((r) => r.reconciled)).toBe(!f.endsWith(".broken"));

      // Every tolerance a parser claims is documented next to it.
      const readme = readFileSync(`${dir}README.md`, "utf8");
      for (const c of results.flatMap((r) => r.checks)) if (c.tolerance) expect(readme).toContain(c.tolerance.reason);
      for (const c of results.flatMap((r) => r.checks)) expect(["money", "count"]).toContain(c.unit);
    });
  }

  test(`${p.id}: a source with a tolerance documents it`, () => {
    if (readFileSync(existsSync(`${dir}index.ts`) ? `${dir}index.ts` : `${dir.slice(0, -1)}.ts`, "utf8").includes("tolerance")) expect(readFileSync(`${dir}README.md`, "utf8")).toContain("## Tolerances");
  });
}
