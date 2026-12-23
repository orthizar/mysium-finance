import { describe, expect, test } from "bun:test";
import { detect, parse, type ParsedDoc } from "../parsers";
import { extractWords } from "../pdf";
import { SYNTHETIC_IBANS } from "../synthetic";
import { drawPdf } from "../synthetic-pdf";
import { GENERATORS, type SynthDoc } from "./index";

const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** The figures of a parse that the generator says it put in. */
function read(doc: SynthDoc, r: ParsedDoc): Record<string, number> {
  const amounts = r.txns.map((t) => (t as { amount: number }).amount);
  const figures: Record<string, () => number> = {
    bookings: () => amounts.length,
    credits: () => total(amounts.filter((a) => a > 0)),
    debits: () => -total(amounts.filter((a) => a < 0)),
    opening: () => (r as { opening: number }).opening,
    closing: () => (r as { closing: number }).closing,
    // Card bills: debt is negative, money out is negative.
    previous: () => -(r as { opening: number }).opening,
    next: () => -(r as { closing: number }).closing,
    payments: () => (r.kind === "evidence" ? (r.fields.payments as number) : -amounts[0]!),
    charges: () => -total(amounts.slice(1)),
    positions: () => (r.kind === "evidence" ? r.holdings.length : -1),
    value: () => (r.kind === "evidence" ? total(r.holdings.map((h) => h.value)) : -1),
  };
  return Object.fromEntries(
    Object.keys(doc.totals).map((k) => {
      if (r.kind === "evidence") {
        if (k in r.fields) return [k, r.fields[k] as number];
        const trade = r.trades[0] as unknown as Record<string, number> | undefined;
        if (trade && k in trade) return [k, trade[k]!];
      }
      return [k, figures[k]!()];
    }),
  );
}

describe.each(Object.keys(GENERATORS))("%s", (id) => {
  const make = (seed: number, months = 3) => GENERATORS[id]!({ seed, months });
  const kind = id.split(".")[1]!;

  test("every generated document is recognised, reconciles and has the known totals", () => {
    for (let seed = 0; seed < 60; seed++) {
      for (const doc of make(seed, 2)) {
        expect(detect({ name: doc.name, mime: "application/pdf", pdf: doc.pdf })).toMatchObject({ parser: { id }, confidence: 0.9 });
        const r = parse(kind, doc.pdf)!;
        expect(r.checks.filter((c) => !c.ok)).toEqual([]);
        expect(r.reconciled).toBe(true);
        expect(read(doc, r)).toEqual(doc.totals);
      }
    }
  });

  test("the PDF extracts to the same figures", async () => {
    for (const doc of make(7)) {
      const r = parse(kind, await extractWords(drawPdf(doc.pdf)))!;
      expect(r.reconciled).toBe(true);
      expect(read(doc, r)).toEqual(doc.totals);
    }
  });

  test("the same seed gives the same bytes, another seed does not", () => {
    const bytes = (seed: number) => make(seed).map((d) => Buffer.from(drawPdf(d.pdf)).toString("base64"));
    expect(bytes(3)).toEqual(bytes(3));
    expect(bytes(3)).not.toEqual(bytes(4));
  });

  test("only allow-listed IBANs appear", () => {
    const text = make(11).flatMap((d) => d.pdf.words.map((w) => w.text)).join(" ");
    for (const m of text.matchAll(/\bCH\d{2}(?: ?\d{4}){4} ?\d\b/g)) expect(SYNTHETIC_IBANS as readonly string[]).toContain(m[0].replace(/ /g, ""));
  });
});

test("statements cover a long month list and run onto further pages", () => {
  const docs = GENERATORS["postfinance.rep"]!({ seed: 7, months: 12 });
  expect(docs.length).toBe(12);
  expect(docs.some((d) => d.pdf.pages.length > 1)).toBe(true);
  for (let i = 1; i < docs.length; i++) expect(docs[i]!.totals.opening).toBe(docs[i - 1]!.totals.closing!);
});
