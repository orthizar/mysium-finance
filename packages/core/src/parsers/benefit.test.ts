/** Benefit statements beyond their fixtures: what is read, what fails the gate, what the anonymiser does. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { anonymise } from "../anonymise";
import type { Word } from "../pdf";
import { detect, parse } from "./index";

const PARSERS = [
  { id: "visana.leistungsabrechnung", kind: "visana" },
  { id: "swica.leistungsabrechnung", kind: "swica" },
];
const load = (id: string, name: string) => {
  const f = JSON.parse(readFileSync(new URL(`./${id.replace(".", "/")}/fixtures/${name}.words.json`, import.meta.url), "utf8"));
  return { pages: f.pages, words: f.words as Word[] };
};
const run = (kind: string, pdf: ReturnType<typeof load>) => {
  const r = parse(kind, pdf)!;
  if (r.kind !== "evidence") throw new Error("not evidence");
  return r;
};

test("a benefit statement is evidence with its figures, never a booking", () => {
  const r = run("visana", load("visana.leistungsabrechnung", "garant"));
  expect(r.txns).toEqual([]);
  expect(r.account).toBeUndefined();
  expect(r.fields).toMatchObject({ tiers: "garant", claims: 2, billed: 150_000, insurerShare: 109_800, patientShare: 40_200, franchise: 25_000, coPay: 12_200, notCovered: 3_000, franchiseUsed: 25_000, franchiseMax: 50_000 });
  // No names, numbers, providers or treatments are kept.
  expect(JSON.stringify([r.fields, r.checks])).not.toMatch(/MUSTER|Praxis|Posten|000\.000/);
});

test("who is paid tells tiers garant from tiers payant", () => {
  expect(run("visana", load("visana.leistungsabrechnung", "payant")).fields).toMatchObject({ tiers: "payant", paidToYou: 0, youOwe: 4_000 });
});

for (const { id, kind } of PARSERS) {
  const good = () => load(id, "garant");

  test(`${id}: detected by content under any file name, and by no other parser`, () => {
    expect(detect({ name: "scan.pdf", mime: "application/pdf", pdf: good() })).toMatchObject({ parser: { id }, confidence: 0.9 });
    expect(detect({ name: "Leistungsabrechnung.pdf", mime: "application/pdf" })).toBeUndefined();
  });

  test(`${id}: any changed or missing figure fails the gate`, () => {
    const figures = good().words.filter((w) => /^\d[\d']*\.\d\d$/.test(w.text) && w.text !== "0.00");
    // Two printed figures nothing has to repeat: the yearly maximum, and the optional transfer sentence.
    const free = id.startsWith("visana") ? (w: Word) => w.page === 3 && (w.y1 > 760 || w.y1 === 359) : () => false;
    for (const target of figures.filter((w) => !free(w))) {
      for (const words of [good().words.map((w) => (w.x1 === target.x1 && w.y1 === target.y1 && w.page === target.page ? { ...w, text: "7.35" } : w)), good().words.filter((w) => !(w.x1 === target.x1 && w.y1 === target.y1 && w.page === target.page))]) {
        expect({ at: `${target.page}/${target.y1}/${target.x1}`, reconciled: run(kind, { ...good(), words }).reconciled }).toEqual({ at: `${target.page}/${target.y1}/${target.x1}`, reconciled: false });
      }
    }
  });

  test(`${id}: the anonymiser keeps no name and the result reconciles`, () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { fixture, expected } = anonymise(good(), id, seed);
      expect(expected.reconciled).toBe(true);
      const text = fixture.words.map((w) => w.text).join(" ");
      expect(text).not.toMatch(/ANNA|Praxis|Posten|Apotheke Muster|Produkt/);
    }
  });
}

test("visana: the insured person's date of birth is dropped, not moved", () => {
  const born = load("visana.leistungsabrechnung", "garant");
  born.words = born.words.map((w) => (w.text === "01.01.1970" ? { ...w, text: "14.03.2025" } : w));
  const text = anonymise(born, "visana.leistungsabrechnung", 1).fixture.words.map((w) => w.text).join(" ");
  expect(text).toContain("01.01.1970");
});

test("visana: a cost share row that repeats (two insured persons) reports no progress", () => {
  const pdf = load("visana.leistungsabrechnung", "garant");
  const second = pdf.words.filter((w) => w.page === 3 && w.y1 > 760).map((w) => ({ ...w, y0: w.y0 + 30, y1: w.y1 + 30 }));
  expect(second.length).toBeGreaterThan(0);
  const r = run("visana", { ...pdf, words: [...pdf.words, ...second] });
  expect(Object.keys(r.fields).filter((k) => /franchise(Used|Max)|coPay(Used|Max)|costShareYear/.test(k))).toEqual([]);
});

test("swica: a balance that you owe is not read as paid to you", () => {
  const pdf = load("swica.leistungsabrechnung", "garant");
  const saldo = pdf.words.find((w) => w.text === "Saldo" && w.x0 < 100)!;
  const words = pdf.words.map((w) => (w.y1 === saldo.y1 && w.text === "Ihren" ? { ...w, text: "unseren" } : w));
  expect(run("swica", { ...pdf, words }).reconciled).toBe(false);
});
