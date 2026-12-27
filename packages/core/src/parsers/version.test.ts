import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { registry, versionOf } from "./index";
import { hashSources, parserSources } from "./version";

const ids = registry.map((p) => p.id);
const names = (id: string) => parserSources(id).map((f) => f.slice(f.indexOf("/src/") + 5));

test("each version is a short hash that stays the same between calls", () => {
  for (const id of ids) {
    expect(versionOf(id)).toMatch(/^[0-9a-f]{12}$/);
    expect(hashSources(parserSources(id))).toBe(versionOf(id));
  }
  expect(new Set(ids.map((id) => versionOf(id))).size).toBe(ids.length);
  expect(versionOf("csv:Example Bank")).toBe(versionOf("csv"));
});

test("a parser's version covers its module, the shared code and the host rules, not other parsers", () => {
  expect(names("postfinance.rep")).toEqual(["parsers/common.ts", "parsers/contract.ts", "parsers/host.ts", "parsers/postfinance/rep/index.ts", "pdf.ts"]);
  expect(names("camt053")).toEqual(["currency.ts", "parsers/camt053.ts", "parsers/common.ts", "parsers/host.ts", "parsers/xml.ts"]);
  expect(names("csv")).toEqual(["currency.ts", "parsers/common.ts", "parsers/csv.ts", "parsers/host.ts"]);
  expect(names("postfinance.tax")).toContain("parsers/postfinance/interest-table.ts");
});

test("a document without a parser depends on every source", () => {
  expect(versionOf("receipt")).toBe(versionOf());
  expect(parserSources("receipt").length).toBeGreaterThan(registry.length);
});

test("every relative import of a hashed file is itself hashed, and tests are not", () => {
  for (const id of [...ids, undefined]) {
    const files = new Set(parserSources(id));
    for (const f of files) {
      expect(f).not.toMatch(/\.test\.ts$/);
      for (const m of readFileSync(f, "utf8").matchAll(/^(?:import|export)(?! type)[^;]*?from\s+["'](\.[^"']*)["']/gm)) {
        const target = resolve(dirname(f), m[1]!);
        expect(files.has(`${target}.ts`) || files.has(`${target}/index.ts`)).toBe(true);
      }
    }
  }
});
