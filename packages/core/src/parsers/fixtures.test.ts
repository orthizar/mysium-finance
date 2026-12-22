/** Runs every registered parser's fixtures (RFC 0005). See CONTRIBUTING.md, "Adding a parser". */
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { detect, parse, registry } from "./index";

for (const p of registry) {
  const dir = new URL(`./${p.id.replace(".", "/")}/`, import.meta.url).pathname;
  const fixtures = existsSync(`${dir}fixtures`)
    ? readdirSync(`${dir}fixtures`).filter((f) => f.endsWith(".words.json")).map((f) => f.slice(0, -".words.json".length))
    : [];

  test(`${p.id}: has a README, a reconciling and a broken fixture`, () => {
    expect(existsSync(`${dir}README.md`)).toBe(true);
    expect(fixtures.some((f) => !f.endsWith(".broken"))).toBe(true);
    expect(fixtures.some((f) => f.endsWith(".broken"))).toBe(true);
  });

  for (const f of fixtures) {
    test(`${p.id}: ${f}`, () => {
      const read = (suffix: string) => JSON.parse(readFileSync(`${dir}fixtures/${f}.${suffix}.json`, "utf8"));
      const input = read("words");
      expect(input).toMatchObject({ synthetic: true, parser: p.id });
      const pdf = { pages: input.pages, words: input.words, ech: input.ech };
      expect(detect({ name: input.name, mime: "application/pdf", pdf })).toMatchObject({ parser: { id: p.id }, confidence: 0.9 });

      const result = parse(p.kind, pdf)!;
      // Through JSON, as stored: absent and undefined are the same.
      expect(JSON.parse(JSON.stringify(result))).toEqual(read("expected"));
      expect(result.reconciled).toBe(!f.endsWith(".broken"));

      // Every tolerance a parser claims is documented next to it.
      const readme = readFileSync(`${dir}README.md`, "utf8");
      for (const c of result.checks) if (c.tolerance) expect(readme).toContain(c.tolerance.reason);
    });
  }

  test(`${p.id}: a source with a tolerance documents it`, () => {
    if (readFileSync(`${dir}index.ts`, "utf8").includes("tolerance")) expect(readFileSync(`${dir}README.md`, "utf8")).toContain("## Tolerances");
  });
}
