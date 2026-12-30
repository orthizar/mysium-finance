/** Every name, number and address here is invented. */
import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detect, parse, registry } from "../parsers";
import { extractWords, type PdfText, type Word } from "../pdf";
import { GENERATORS } from "../synth";
import { SYNTHETIC_IBANS } from "../synthetic";
import { drawPdf } from "../synthetic-pdf";
import { RULES } from "./amounts";
import { anonymise, AnonymiseError, boilerplate, pdfParsers, scan } from "./index";
import { anonymiseFile } from "./write";

/** A valid Swiss IBAN that is not on the allow-list. */
function iban(bban: string): string {
  const check = 98n - (BigInt(`${bban}121700`) % 97n);
  return `CH${String(check).padStart(2, "0")}${bban}`;
}
const IBAN = iban("09000123456789012");
const spaced = IBAN.replace(/(.{4})(?=.)/g, "$1 ");

/** A word in 8 pt Courier: `x` is the left edge, or the right edge when `right`. */
const w = (text: string, x: number, y1: number, right = false): Word => {
  const width = text.length * 4.8;
  const x0 = right ? x - width : x;
  return { page: 1, text, x0, x1: x0 + width, y0: y1 - 8, y1 };
};

// Right edges of the Gutschrift, Lastschrift, Valuta and Saldo columns.
const [CREDIT, DEBIT, VALUTA, SALDO] = [340, 420, 470, 560];

function statement(closing = "8'190.63"): PdfText {
  const words: Word[] = [
    w("Kontoauszug 01.01.2026 - 31.01.2026", 40, 40),
    w(`IBAN ${spaced}`, 40, 55),
    w("Herr Xaver Zurbriggen", 40, 70),
    w("Hinterdorfweg 37, 3929 Täsch", 40, 85),
    w("geb. 14.03.81 am 2. Mai 1979", 40, 100),
    w("Tel. +41 79 912 34 56", 40, 115),
    w("xaver.zurbriggen@example.org", 40, 130),
    w("Datum", 40, 150),
    w("Text", 112, 150),
    w("Gutschrift", CREDIT, 150, true),
    w("Lastschrift", DEBIT, 150, true),
    w("Valuta", 430, 150),
    w("Saldo", SALDO, 150, true),
    w("Kontostand", 112, 165),
    w("2'345.67", SALDO, 165, true),
    w("05.01.26", 40, 180),
    w("Lohn Kwiatkowski GmbH", 112, 180),
    // A thousands gap wider than a word gap: two words, one amount.
    w("6", CREDIT - 33.6, 180, true),
    w("144.13", CREDIT, 180, true),
    w("05.01.26", VALUTA, 180, true),
    // Split words: one by a kerning gap (merged on reading), one by a real gap.
    w("Zurbr", 112, 195),
    w("iggen-Konto", 136.5, 195),
    w("12.01.26", 40, 210),
    w("Metzgerei Abgottspon", 112, 210),
    w("299.17", DEBIT, 210, true),
    w("12.01.26", VALUTA, 210, true),
    w("XAVERZURBRIGGEN Ref 210000000003139471430009017", 112, 225),
    w("31.01.26", 40, 240),
    w("Total", 112, 240),
    w("6 144.13", CREDIT, 240, true),
    w("299.17", DEBIT, 240, true),
    w("Kontostand", 112, 255),
    w(closing, SALDO, 255, true),
  ];
  return { pages: [{ width: 595, height: 842 }], words };
}

const PERSONAL = [
  "xaver", "zurbr", "iggen", "hinterdorf", "3929", "täsch", "tasch", "kwiatkowski", "gmbh", "metzgerei", "abgottspon",
  "herr", "example.org", "912 34", "14.03.81", "1979", "mai", "210000000003139471430009017", "secretauthor",
  IBAN, spaced, IBAN.slice(4), "0900 0123",
  "2'345.67", "6'144.13", "6 144.13", "144.13", "299.17", "8'190.63", "234567", "614413", "29917", "819063",
];
const assertClean = (s: string) => {
  const low = s.toLowerCase();
  for (const p of PERSONAL) expect(low).not.toContain(p.toLowerCase());
};

const tmp = () => mkdtempSync(join(tmpdir(), "anonymise-test-"));
/** The input PDF, with author metadata the output must not carry. */
function input(dir: string, pdf = statement()): string {
  const path = join(dir, "REP_Zurbriggen_Xaver.pdf");
  const bytes = new TextDecoder("latin1").decode(drawPdf(pdf)).replace("trailer\n<< ", "trailer\n<< /Info << /Author (SECRETAUTHOR) >> ");
  writeFileSync(path, Buffer.from(bytes, "latin1"));
  return path;
}

test("the test statement reconciles before anonymising", async () => {
  expect(parse("rep", await extractWords(drawPdf(statement())))?.reconciled).toBe(true);
});

test("no personal value survives in any output, and the result still reconciles", async () => {
  for (const seed of [1, 2, 3, 42, 99]) {
    const dir = tmp();
    const r = await anonymiseFile(input(dir), "postfinance.rep", { pdf: true, seed });
    expect(readdirSync(dir).sort()).toEqual([
      "REP_Zurbriggen_Xaver.pdf",
      "postfinance.rep.anonymised.expected.json",
      "postfinance.rep.anonymised.pdf",
      "postfinance.rep.anonymised.words.json",
    ]);
    for (const f of r.files) assertClean(readFileSync(f, "latin1") + readFileSync(f, "utf8"));
    const { words, pages, name } = r.fixture;
    expect(name).toBe("REP_synthetic.pdf");
    expect(detect({ name, mime: "application/pdf", pdf: { pages, words } })).toMatchObject({ confidence: 0.9, parser: { id: "postfinance.rep" } });
    expect(r.expected.reconciled).toBe(true);
    expect(r.expected.txns.length).toBe(2);
    // The IBAN, split into words by the PDF, comes out as an allow-listed one the parser reads.
    expect(SYNTHETIC_IBANS as readonly string[]).toContain((r.expected as { account: string }).account);
    expect(JSON.parse(JSON.stringify(parse("rep", { pages, words })))).toEqual(JSON.parse(readFileSync(r.files[1]!, "utf8")));
    // The re-drawn PDF extracts to the same result.
    const again = parse("rep", await extractWords(new Uint8Array(readFileSync(r.files[2]!))))!;
    expect(again.reconciled).toBe(true);
    expect(again.txns.map((t) => t.amount)).toEqual(r.expected.txns.map((t) => t.amount));
  }
});

test("birth dates are not merely shifted, and the column layout is kept", () => {
  const { fixture } = anonymise(statement(), "postfinance.rep", 5);
  const all = fixture.words.map((x) => x.text).join(" ");
  expect(all).toContain("01.01.70"); // the 1981 date
  expect(all).not.toContain("1978");
  for (const label of ["Gutschrift", "Lastschrift", "Saldo"]) {
    const before = statement().words.find((x) => x.text === label)!;
    expect(fixture.words.find((x) => x.text === label)).toMatchObject({ x0: Math.round(before.x0 * 100) / 100, y1: before.y1 });
  }
});

test("identifiers that look like a date or a year are replaced, not shifted", () => {
  const pdf = statement();
  pdf.words.push(w("Konto 25.90.45 - 2025 Boudry", 112, 270));
  for (let seed = 0; seed < 10; seed++) {
    const line = anonymise(pdf, "postfinance.rep", seed).fixture.words.find((x) => x.y1 === 270)!.text;
    expect(line).not.toMatch(/90\.45|2025|2024|2023|Boudry|Konto/);
    expect(line).toMatch(/000\.000\.\d{3} - ID\d{4} /);
  }
});

test("repeated values get the same placeholder, different ones different", () => {
  const pdf = statement();
  pdf.words.push(w("Metzgerei Abgottspon", 112, 270), w("Coiffeur Imboden", 112, 285));
  const texts = anonymise(pdf, "postfinance.rep", 7).fixture.words;
  const at = (y: number) => texts.find((x) => x.y1 === y && x.x0 === 112)!.text;
  expect(at(270)).toBe(at(210));
  expect(at(285)).not.toBe(at(210));
});

test("a placeholder never repeats a value of the original", () => {
  const pdf = statement();
  pdf.words.push(w("Pizzeria Roma Muster AG Beispiel", 112, 270));
  const all = anonymise(pdf, "postfinance.rep", 7).fixture.words.map((x) => x.text).join(" ").toLowerCase();
  for (const p of ["pizzeria", "roma", "muster", "beispiel"]) expect(all).not.toContain(p);
});

test("nothing is written when the original does not reconcile, without quoting it", async () => {
  const dir = tmp();
  const err = await anonymiseFile(input(dir, statement("1.00")), "postfinance.rep").catch((e) => e);
  expect(err).toBeInstanceOf(AnonymiseError);
  expect(err.message).toContain("does not reconcile");
  assertClean(err.message);
  expect(readdirSync(dir)).toEqual(["REP_Zurbriggen_Xaver.pdf"]);
});

test("nothing is written for an unknown parser, the wrong parser or a file that is no PDF", async () => {
  const dir = tmp();
  const path = input(dir);
  await expect(anonymiseFile(path, "postfinance.nope")).rejects.toThrow("unknown parser");
  await expect(anonymiseFile(path, "postfinance.tax")).rejects.toThrow(AnonymiseError);
  writeFileSync(join(dir, "text.pdf"), "Xaver Zurbriggen");
  await expect(anonymiseFile(join(dir, "text.pdf"), "postfinance.rep")).rejects.toThrow("cannot read");
  expect(readdirSync(dir).sort()).toEqual(["REP_Zurbriggen_Xaver.pdf", "text.pdf"]);
});

test("existing files are not overwritten and no partial result stays", async () => {
  const dir = tmp();
  const path = input(dir);
  const taken = join(dir, "postfinance.rep.anonymised.expected.json");
  writeFileSync(taken, "keep");
  await expect(anonymiseFile(path, "postfinance.rep")).rejects.toThrow("already exists");
  expect(readFileSync(taken, "utf8")).toBe("keep");
  expect(readdirSync(dir).length).toBe(2);
});

test.skipIf(process.getuid?.() === 0)("a directory that cannot be written to gets nothing", async () => {
  const dir = tmp();
  const path = input(dir);
  chmodSync(dir, 0o500);
  try {
    await expect(anonymiseFile(path, "postfinance.rep")).rejects.toThrow("could not write");
    expect(readdirSync(dir).length).toBe(1);
  } finally {
    chmodSync(dir, 0o700);
  }
});

test("a document the parser would no longer recognise is refused", () => {
  const pdf = statement();
  // Without the boilerplate title "Kontoauszug" on page 1, detection is by name only.
  pdf.words[0] = w("Auszug 01.01.2026 - 31.01.2026", 40, 40);
  expect(() => anonymise(pdf, "postfinance.rep", 1)).toThrow("no longer recognises");
});

test("the final scan catches what the replacement might miss", () => {
  const phrases = [["^", "Total"]];
  const sensitive = { words: new Set(["zurbriggen"]), digits: new Set([IBAN.toLowerCase()]) };
  const used = new Set(["29917:2"]);
  const run = (words: Word[], expected: unknown = {}) => () => scan(words, expected, phrases, used, sensitive);
  expect(run([w("Total", 40, 50), w("Muster", 112, 50)])).not.toThrow();
  expect(run([w("XAVERZURBRIGGEN-Konto", 40, 50)])).toThrow("replaced value");
  expect(run([w("Zurbrïggen", 40, 50)])).toThrow("replaced value");
  expect(run([w("Zur", 40, 50), w("briggen", 80, 50)])).toThrow("replaced value");
  expect(run([w(spaced, 40, 50)])).toThrow("replaced value");
  expect(run([w("299.17", 40, 50)])).toThrow("original amount");
  expect(run([w("-299.17", 40, 50)])).toThrow("original amount");
  expect(run([], { txns: [{ amount: -29917 }] })).toThrow("original amount");
});

test("text parsers are refused with the reason, before the file is read", async () => {
  const text = registry.filter((p) => p.input === "text");
  expect(text.map((p) => p.id).sort()).toEqual(["camt053", "csv", "revolut.crypto_csv"]);
  for (const p of text) {
    await expect(anonymiseFile(join(tmp(), "missing"), p.id)).rejects.toThrow("PDFs only");
    expect(() => anonymise(statement(), p.id, 1)).toThrow("PDFs only");
  }
});

test("every registered PDF parser is supported, over many seeds", () => {
  // Everything not marked `input: "text"`: a new PDF parser without a rule fails here.
  expect(Object.keys(RULES).sort()).toEqual(pdfParsers().map((p) => p.id).sort());
  for (const p of pdfParsers()) {
    const dir = new URL(`../parsers/${p.id.replace(".", "/")}/`, import.meta.url).pathname;
    for (const f of readdirSync(`${dir}fixtures`).filter((f) => f.endsWith(".words.json") && !f.includes(".broken"))) {
      const original = JSON.parse(readFileSync(`${dir}fixtures/${f}`, "utf8")) as PdfText;
      for (let seed = 0; seed < 8; seed++) expect(anonymise(original, p.id, seed).expected.reconciled).toBe(true);
    }
  }
});

test("generated documents of every layout can be anonymised, as words and as extracted PDFs", async () => {
  for (const [id, generate] of Object.entries(GENERATORS)) {
    for (const [i, doc] of generate({ seed: 5, months: 3 }).entries()) {
      for (const pdf of [doc.pdf, await extractWords(drawPdf(doc.pdf))]) {
        const { expected, fixture } = anonymise(pdf, id, i);
        expect(expected.reconciled).toBe(true);
        expect(fixture.pages.length).toBe(doc.pdf.pages.length);
      }
    }
  }
});

test("boilerplate lists hold single words only inside a whole line", () => {
  for (const p of pdfParsers()) {
    const list = boilerplate(readFileSync(new URL(`../parsers/${p.id.replace(".", "/")}/README.md`, import.meta.url), "utf8"));
    expect(list.length).toBeGreaterThan(0);
    for (const entry of list) {
      const literals = entry.split(" ").filter((t) => !/^(\^|\$|-|–|%|\{.*\})$/.test(t));
      // Digits only as the salary certificate's form numbers, at the start of a line, and as the
      // name of pillar 3a within a phrase (alone, "3a" is a house number).
      expect([entry, literals.some((t, i) => /\d/.test(t) && !(i === 0 && entry.startsWith("^ ") && /^[\d.]+$/.test(t)) && !(t === "3a" && /^(Säule|pilier|pillier|pilastro)$/.test(literals[i - 1] ?? "")))]).toEqual([entry, false]);
      if (literals.filter((t) => /\p{L}/u.test(t)).length < 2) {
        // "^ Lohnausweis {*}" is a title followed by the holder's name.
        expect([entry, entry.startsWith("^ ") && (entry.endsWith(" $") || entry === "^ Lohnausweis {*}")]).toEqual([entry, true]);
      }
    }
  }
});

test("the synthetic IBANs are exactly the ones the fixtures guard allows", () => {
  const workflow = readFileSync(new URL("../../../../.github/workflows/pr-checks.yml", import.meta.url), "utf8");
  expect(/IBAN_ALLOWLIST: (.*)/.exec(workflow)![1]!.trim().split(/\s+/)).toEqual([...SYNTHETIC_IBANS]);
});
