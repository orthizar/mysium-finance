/** Privacy-review findings, as inputs that once leaked. Every name, number and address is invented. */
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PdfText, Word } from "../pdf";
import { GENERATORS } from "../synth";
import { drawPdf } from "../synthetic-pdf";
import { anonymise, AnonymiseError, scan } from "./index";

const w = (text: string, x0: number, y1: number): Word => ({ page: 1, text, x0, x1: x0 + text.length * 4.8, y0: y1 - 8, y1 });
const fixture = (path: string): PdfText => JSON.parse(readFileSync(new URL(`../parsers/${path}.words.json`, import.meta.url), "utf8"));
const plus = (base: PdfText, ...words: Word[]): PdfText => ({ pages: base.pages, words: [...base.words, ...words] });
/** The text of every output word on the line with baseline `y`. */
const lineAt = (words: Word[], y: number) => words.filter((x) => x.y1 === y).map((x) => x.text).join(" ");

const PARSERS = {
  "postfinance.rep": "postfinance/rep/fixtures/statement",
  "postfinance.kk": "postfinance/kk/fixtures/bill",
  "postfinance.kk_interest": "postfinance/kk_interest/fixtures/closing",
  "postfinance.tax": "postfinance/tax/fixtures/closing",
  "postfinance.cre": "postfinance/cre/fixtures/confirmation",
  "postfinance.dep": "postfinance/dep/fixtures/custody-fee",
  "ch.lohnausweis": "ch/lohnausweis/fixtures/certificate",
};

const SURNAMES = ["Preis", "Kurs", "Lohn", "Seite", "Zins", "Total", "Text", "Betrag", "E", "Saldo", "Datum", "Position", "Zahlung", "Kontostand", "Andere", "Visa"];
const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

/** Each line is one person: the word alone, with a first name, after a title and as an initial. */
const people = (names: string[]) =>
  names.flatMap((n) => [n, `${n} Xaver`, `Herr ${n}`, `${n}. Zurbriggen`]).map((text, i) => ({ text, y: 400 + i * 15 }));

for (const [id, path] of Object.entries(PARSERS)) {
  test(`1 and 2: surnames that are boilerplate words or months do not survive (${id})`, () => {
    const base = fixture(path);
    // On a statement these stand below the table: the parser reads "Total …" inside it as a sum.
    const footer = id === "postfinance.rep" ? [w("Freundliche Grüsse", 112, 385)] : [];
    const lines = people([...SURNAMES, ...MONTHS]);
    for (const line of lines) {
      const out = anonymise(plus(base, ...footer, w(line.text, 112, line.y)), id, 1).fixture.words;
      const got = lineAt(out, line.y).split(/[^\p{L}]+/u);
      for (const name of line.text.split(/[^\p{L}]+/u).filter(Boolean)) expect([line.text, got.includes(name)]).toEqual([line.text, false]);
    }
  });
}

test("3: a salary certificate keeps neither day nor month of any date", () => {
  const dates = ["17.03.2025", "14.02.2025", "03.11.2024", "01.01.2025", "31.12.2025"];
  const pdf = plus(fixture(PARSERS["ch.lohnausweis"]), w("Kind 17.03.2025 Eintritt 14.02.2025 und 03.11.2024", 40, 300));
  const seen = new Set<string>();
  for (let seed = 0; seed < 40; seed++) {
    const { fixture: out, expected } = anonymise(pdf, "ch.lohnausweis", seed);
    const printed = out.words.map((x) => x.text).join(" ").match(/\d{2}\.\d{2}\.\d{4}/g)!;
    for (const date of dates) expect(printed.map((d) => d.slice(0, 6))).not.toContain(date.slice(0, 6));
    for (const d of printed) seen.add(d.slice(0, 6));
    expect(expected.reconciled).toBe(true);
  }
  expect(seen.size).toBeGreaterThan(50);
});

test("4: placeholders do not take the original's shape", () => {
  const originals = ["xaver.z7@ex-ample.org", "AB12-CD34.ef/9", "+41(0)79", "756.1234.5678.97", "a.b@c.ch", "Q7", "WWWWWWWWWWWWWWWWWWWWWWWW", "Li"];
  for (const original of originals) {
    const out = lineAt(anonymise(plus(fixture(PARSERS["postfinance.rep"]), w(original, 112, 400)), "postfinance.rep", 1).fixture.words, 400);
    expect([original, /^(ID\d{4}|000\.000\.\d{3}|[A-ZÄÖÜ][a-zäöü]+( [A-Za-zÄÖÜäöü]+)?|MUSTER ANNA|BEISPIEL BEAT|VORLAGE CARLA|PROBE DANIEL)$/.test(out)]).toEqual([original, true]);
  }
});

test("5: symbols outside the allowed punctuation are replaced, private-use characters refused", () => {
  const base = fixture(PARSERS["postfinance.rep"]);
  for (const symbols of ["Ⓜⓔⓘⓔⓡ", "Ⓩ Ⓤ Ⓡ", "★☆★", "🅼🅴🅸", "⠍⠑⠊⠑⠗", "​⁣", "▲▼"]) {
    const out = anonymise(plus(base, w(symbols, 112, 400)), "postfinance.rep", 1).fixture.words.map((x) => x.text).join("");
    for (const c of symbols.replace(/\s/g, "")) expect(out).not.toContain(c);
  }
  for (const bad of ["", "Meier", "\u{F0000}", "͸"]) {
    expect(() => anonymise(plus(base, w(bad, 112, 400)), "postfinance.rep", 1)).toThrow(AnonymiseError);
  }
});

test("6: the gap after a word does not tell how long the word was", () => {
  const out = (first: string, second: string) =>
    anonymise(plus(fixture(PARSERS["postfinance.rep"]), w(first, 112, 400), w(second, 112 + (first.length + 1) * 4.8, 400)), "postfinance.rep", 1).fixture.words.filter((x) => x.y1 === 400);
  expect(out("Abc", "Def")).toEqual(out("Abcdefghijklm", "Nopqrstuvwxyz"));
});

test("6: large print merges neighbouring replaced words too", () => {
  // 16 pt: a word space is 9.6 pt.
  const big = (text: string, x0: number): Word => ({ page: 1, text, x0, x1: x0 + text.length * 9.6, y0: 484, y1: 500 });
  const out = (first: string, second: string) =>
    anonymise(plus(fixture(PARSERS["postfinance.rep"]), big(first, 112), big(second, 112 + (first.length + 1) * 9.6)), "postfinance.rep", 1).fixture.words.filter((x) => x.y1 === 500);
  expect(out("Abc", "Def").length).toBe(1);
  expect(out("Abc", "Def")).toEqual(out("Abcdefghijklm", "Nopqrstuvwxyz"));
});

test("a date on a line about a birth is not shifted", () => {
  const year = 2025;
  const labels = ["geb.", "geboren am", "Geburtsdatum:", "né le", "née le", "né(e) le", "nato il", "nata il", "Date de naissance", "Data di nascita"];
  for (const [id, path] of [["postfinance.rep", PARSERS["postfinance.rep"]], ["ch.lohnausweis", PARSERS["ch.lohnausweis"]]] as const) {
    for (const label of labels) {
      const out = anonymise(plus(fixture(path), w(`Kind ${label} 17.03.${year}`, 112, 400)), id, 1).fixture.words;
      expect([id, label, lineAt(out, 400).match(/\d{2}\.\d{2}\.\d{4}/)?.[0]]).toEqual([id, label, "01.01.1970"]);
    }
  }
  // "Gebühren" is no birth: its date moves like any other.
  const out = anonymise(plus(fixture(PARSERS["postfinance.rep"]), w("Gebühren 17.01.2026", 112, 400)), "postfinance.rep", 1).fixture.words;
  expect(lineAt(out, 400)).not.toContain("1970");
});

test("a date far after the document's own years is an identifier", () => {
  for (const code of ["12.05.2087", "01.02.2039"]) {
    for (let seed = 0; seed < 10; seed++) {
      const line = lineAt(anonymise(plus(fixture(PARSERS["postfinance.rep"]), w(code, 112, 400)), "postfinance.rep", seed).fixture.words, 400);
      expect(line).toMatch(/^000\.000\.\d{3}$/);
    }
  }
});

test("7: the command line prints no directory", () => {
  const dir = mkdtempSync(join(tmpdir(), "Zurbriggen-"));
  const file = join(dir, "in.pdf");
  const script = new URL("../../scripts/anonymise.ts", import.meta.url).pathname;
  require("node:fs").writeFileSync(file, drawPdf(GENERATORS["postfinance.rep"]!({ seed: 1 })[0]!.pdf));
  // Success, "already exists" and an unreadable input.
  const codes = [file, file, join(dir, "none.pdf")].map((input) => {
    const r = Bun.spawnSync([process.execPath, script, input, "--parser", "postfinance.rep"]);
    expect(r.stdout.toString() + r.stderr.toString()).not.toContain("Zurbriggen-");
    return r.exitCode;
  });
  expect(codes).toEqual([0, 1, 1]);
});

const words = (out: Word[]) => out.map((x) => x.text).join(" ");
const EVIDENCE = {
  "swissquote.dividends": "swissquote/dividends/fixtures/statement",
  "swissquote.interest": "swissquote/interest/fixtures/statement",
  "swissquote.portfolio": "swissquote/portfolio/fixtures/statement",
  "revolut.crypto": "revolut/crypto/fixtures/statement",
};

test("8: Swissquote and Revolut layouts keep no holder, security, coin or depot number", () => {
  for (const [id, path] of Object.entries(EVIDENCE)) {
    const pdf = plus(fixture(path), w("Kunde: 7654321 - Zurbriggen Xaver", 300, 500));
    for (let seed = 0; seed < 5; seed++) {
      const { fixture: out, expected } = anonymise(pdf, id, seed);
      expect(expected.reconciled).toBe(true);
      // The synthetic IBANs hold "1234567" themselves, so the depot number is matched as a word.
      expect(words(out.words)).not.toMatch(/Zurbriggen|Xaver|7654321|SWQ|AAA|BBB|\b1234567\b|Muster Aktien|Muster Coin|IE0000000002/);
    }
  }
});

test("8: a Revolut statement's dates move and stay written out; a coin gets a made-up symbol", () => {
  const { fixture: out, expected } = anonymise(fixture(EVIDENCE["revolut.crypto"]), "revolut.crypto", 1);
  expect(words(out.words)).toMatch(/Period [A-Z][a-z]{2} \d{1,2}, \d{4} - [A-Z][a-z]{2} \d{1,2}, \d{4}/);
  expect(words(out.words)).not.toContain("Dec 31, 2025");
  if (expected.kind !== "evidence") throw new Error("not evidence");
  expect(expected.holdings.map((h) => h.isin)).toEqual(["crypto:ZZA"]);
});

/** The pillar 3a form with its figure column and heading letter-spaced, as a scan's text layer has them. */
function scanned(): PdfText {
  const base = fixture("ch/pillar3a/fixtures/certificate");
  return {
    pages: base.pages,
    words: base.words.flatMap((x) => {
      if (x.text === "Jahr - Année - Anno") return [{ ...x, text: "J a h r - A n n a o - A n n o" }];
      if (x.x0 < 500) return [x];
      const step = (x.x1 - x.x0) / x.text.length;
      return [...x.text].map((text, i) => ({ ...x, text, x0: x.x0 + i * step, x1: x.x0 + (i + 1) * step }));
    }),
  };
}

test("9: a scanned 3a certificate with letter-spaced figures can be anonymised", () => {
  for (let seed = 0; seed < 5; seed++) {
    const { fixture: out, expected } = anonymise(scanned(), "ch.pillar3a", seed);
    expect(expected.reconciled).toBe(true);
    expect(words(out.words)).not.toMatch(/4'000\.00|2'500\.00|6'500\.00/);
    expect(lineAt(out.words, 385)).not.toContain("2025");
    expect(words(out.words)).toContain("Jahr - Année - Anno");
  }
});

test("10: letters spaced wide apart do not get one placeholder per letter of the alphabet", () => {
  const spelled = [..."ANNANANNA"].map((c, i) => w(c, 60 + i * 30, 500));
  const out = anonymise(plus(fixture(PARSERS["postfinance.rep"]), ...spelled), "postfinance.rep", 1).fixture.words.filter((x) => x.y1 === 500);
  expect(out.length).toBe(spelled.length);
  expect(new Set(out.map((x) => x.text)).size).toBe(spelled.length);
});

test("11: the anonymiser has no debug output that could print the document", () => {
  const dir = new URL(".", import.meta.url).pathname;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
    expect([f, /console\.|process\.(env|stdout|stderr)/.test(readFileSync(join(dir, f), "utf8"))]).toEqual([f, false]);
  }
});

test("12: on a 3a form only the year above the amount column moves; other 20xx figures do not survive", () => {
  const base = fixture("ch/pillar3a/fixtures/certificate");
  // A postcode, a reference and a year of birth in the right-hand part of the page, away from the column heading.
  const others = ["2025", "2026", "2027"].map((text, i) => w(text, 505, 320 + i * 20));
  const below = { ...w("2025", 505, 700), page: 2 };
  for (let seed = 0; seed < 5; seed++) {
    const { fixture: out, expected } = anonymise(plus(base, ...others, below), "ch.pillar3a", seed);
    expect(expected.reconciled).toBe(true);
    for (const y of [320, 340, 360, 700]) expect(lineAt(out.words, y)).toMatch(/^ID\d{4}$/);
  }
});

test("12: a 3a form without any printed date cannot tell its own year, and is refused", () => {
  const base = fixture("ch/pillar3a/fixtures/certificate");
  const undated = { pages: base.pages, words: base.words.filter((x) => !/\d\.\d\d\.\d{4}/.test(x.text)) };
  expect(() => anonymise(undated, "ch.pillar3a", 1)).toThrow(AnonymiseError);
});

test("13: the final scan sees a whole-number quantity that survived", () => {
  const none = { words: new Set<string>(), digits: new Set<string>() };
  const run = (text: string) => () => scan([w(text, 40, 50)], {}, [], new Set(), none, new Set(["1250"]));
  for (const text of ["1250", "1'250", "1,250 ZZA"]) expect(run(text)).toThrow("original amount");
  expect(run("1251")).not.toThrow();
  // A made-up depot number is padded with zeros: no figure is printed like that.
  expect(run("0001250")).not.toThrow();
});
