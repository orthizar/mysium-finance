import { expect, test } from "bun:test";
import { extractWords } from "../../../pdf";
import { rightAt, textPdf, type PdfItem } from "../../../test-support/pdf";
import { parseLohnausweis } from ".";
import { kindFromName } from "../../index";

/**
 * A synthetic form 11 as a text-layer PDF, laid out like the official form: Ziffer numbers in a
 * left column, labels beside them, whole-franc amounts right-aligned at x = 557, and the period
 * dates on one header line. Only invented values (MUSTER ANNA, round numbers).
 */
function form(over: { net?: string; from?: string; to?: string } = {}): PdfItem[] {
  const amt = (text: string, y: number): PdfItem => ({ x: rightAt(557, text), y, text });
  const z = (text: string, y: number, x = 57): PdfItem => ({ x, y, text });
  return [
    { x: 110, y: 60, text: "Lohnausweis - Certificat de salaire - Certificato di salario", size: 14 },
    z("MUSTER ANNA", 78, 200),
    z("D", 103, 57),
    z("2025", 103, 72),
    z("E", 103, 150),
    z("01.01.2025", 103, 169),
    z("31.12.2025", 103, 240),
    z("Herr", 215, 340),
    z("MUSTER ANNA", 230, 340),
    z("1.", 297),
    z("Lohn", 297, 67),
    amt("80000", 314),
    z("2.", 328),
    z("Gehaltsnebenleistungen", 328, 67),
    z("2.1", 328, 172),
    z("2.2", 345, 172),
    z("2.3", 356, 172),
    z("3.", 375),
    amt("5000", 388),
    z("4.", 400),
    z("5.", 419),
    z("6.", 435),
    z("7.", 450),
    z("8", 465),
    z("Bruttolohn total", 465, 67),
    amt("85000", 466),
    z("9.", 481),
    amt("4500", 481),
    z("10", 498, 54),
    z("10.1", 498, 191),
    z("10.2", 513, 191),
    z("11.", 528, 54),
    z("Nettolohn", 528, 67),
    amt(over.net ?? "80500", 528),
    z("12.", 551, 54),
    z("13.", 569, 54),
    z("14.", 685, 54),
    z("15.", 716, 54),
  ];
}

const parse = (items: PdfItem[]) => extractWords(textPdf(items)).then((pdf) => parseLohnausweis(pdf));

test("a form 11 laid out like the official one reconciles through pdf.js extraction", async () => {
  const r = await parse(form());
  expect(r.checks.filter((c) => !c.ok)).toEqual([]);
  expect(r.reconciled).toBe(true);
  expect(r.fields).toMatchObject({ salary: 8_000_000, irregular: 500_000, gross: 8_500_000, social: 450_000, net: 8_050_000 });
  expect(r.fields.periodStart).toBe("2025-01-01");
  expect(r.fields.periodEnd).toBe("2025-12-31");
});

test("a wrong net on the same layout does not reconcile and creates nothing", async () => {
  const r = await parse(form({ net: "80600" }));
  expect(r.reconciled).toBe(false);
  expect(r.txns ?? []).toEqual([]);
  expect(r.checks.find((c) => !c.ok)?.name).toContain("net");
});

test("the usual employer file names are recognised", () => {
  for (const n of ["d_Lohnausweis_00012345.pdf", "2025_Lohnausweis.pdf", "Lohnausweis-2025.pdf"]) expect(kindFromName(n)).toBe("lohnausweis");
  expect(kindFromName("Kontoauszug.pdf")).toBe("unknown");
});
