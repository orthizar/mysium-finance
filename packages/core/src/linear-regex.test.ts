import { expect, test } from "bun:test";
import { counterparty, stripCountry } from "./counterparty";
import { bookingLine, foreignTail } from "./parsers/postfinance/kk";
import { isStatementHeader } from "./parsers/postfinance/rep";
import { ruleLabel } from "./categorise";

/** The regexes these functions replaced, kept here as the reference for equivalence. */
const oldHeader = (s: string) => /^Datum\b.*Gutschrift.*Lastschrift/.test(s);
const oldForeign = (s: string) => /\s([A-Z]{3})\s+([\d'.]+\.\d{2})$/.exec(s);
const oldBooking = (s: string) => /^(\d{2}\.\d{2}\.\d{2})\s+(?:(\d{2}\.\d{2}\.\d{2})\s+)?(.*)$/.exec(s);
const oldStrip = (s: string) => s.replace(/\s+\((CH|DE|FR|IT|AT)\)$/i, "");

const headers = [
  "Datum Text Gutschrift Lastschrift Valuta Saldo",
  "Datum  Gutschrift   Lastschrift",
  "Datum Lastschrift Gutschrift",
  "Datumx Gutschrift Lastschrift",
  "Datum",
  "Datum Gutschrift",
  "Kontoauszug Datum Gutschrift Lastschrift",
  "Datum.Gutschrift.Lastschrift",
  "Datum-Gutschrift-Lastschrift",
  "DatumGutschriftLastschrift",
  "Datum GutschriftLastschrift",
  "",
];
test("the statement header check matches the old regex", () => {
  for (const h of headers) expect(isStatementHeader(h)).toBe(oldHeader(h));
});

const tails = [
  "Pizzeria Roma USD 12.50",
  "Pizzeria Roma  EUR   1'234.50",
  "Pizzeria Roma USD 12.5",
  "Pizzeria Roma usd 12.50",
  "Pizzeria Roma USDX 12.50",
  "USD 12.50",
  " USD 12.50",
  "Pizzeria Roma USD 12.50 ",
  "Pizzeria Roma USD12.50",
  "Pizzeria Roma XUSD 12.50",
  "12.50",
  "",
  "A B C EUR 0.05",
  "Shop GBP 1'000.00",
];
test("the foreign-currency tail matches the old regex, including the cut position", () => {
  for (const t of tails) {
    const o = oldForeign(t);
    const n = foreignTail(t);
    expect(n === undefined).toBe(o === null);
    if (o && n) expect([n.index, n.currency, n.amount]).toEqual([o.index, o[1]!, o[2]!]);
  }
});

const lines = [
  "01.02.26 Pizzeria Roma",
  "01.02.26   03.02.26   Pizzeria Roma USD 12.50",
  "01.02.26 03.02.26",
  "01.02.26 03.02.26 ",
  "01.02.26\t03.02.26\tShop",
  "01.02.26",
  "01.02.26 ",
  "1.02.26 Shop",
  "01.02.2026 Shop",
  "01.02.26 99.99.99 Shop",
  "01.02.26 03.02.26x Shop",
  "01.02.26 03.02.26Shop",
  "01.02.26 Shop\nmore",
  "01.02.26 \n Shop",
  "01.02.26 Shop\u2028x",
  " 01.02.26 Shop",
  "",
];
test("the booking line scan matches the old regex, groups included", () => {
  for (const l of lines) {
    const o = oldBooking(l);
    const n = bookingLine(l);
    expect(n === undefined).toBe(o === null);
    if (o && n) expect([n[1], n[2], n[3]]).toEqual([o[1]!, o[2], o[3]!]);
  }
});

const names = ["Muster AG (CH)", "Muster AG   (de)", "Muster AG(CH)", "(CH)", " (CH)", "Muster (ES)", "Muster AG (CH) ", "Muster\t(AT)", "Muster (CH) (DE)", ""];
test("the country suffix strip matches the old regex", () => {
  for (const n of names) expect(stripCountry(n)).toBe(oldStrip(n));
  expect(counterparty("Muster AG   (CH)", [])).toBe("Muster AG");
});

test("own transfers are still recognised: anchored KONTOÜBERTRAG or ÜBERTRAG AUF/VON anywhere", () => {
  const t = (text: string) => ({ text, details: [], counterparty: "", amount: -1000, date: "2026-01-01", boxes: [] }) as never;
  const own = (text: string) => ruleLabel(t(text), [], [], [])?.category;
  expect(own("KONTOÜBERTRAG")).toBe("transfer.own");
  expect(own("Dauerauftrag ÜBERTRAG AUF Sparkonto")).toBe("transfer.own");
  expect(own("Dauerauftrag KONTOÜBERTRAG")).toBeUndefined();
});

/** Quadratic regexes take seconds on these; linear scans take milliseconds. */
const FAST_MS = 250;
const time = (fn: () => unknown) => {
  const t0 = performance.now();
  fn();
  return performance.now() - t0;
};
test("adversarial input stays linear", () => {
  const n = 60_000;
  expect(time(() => isStatementHeader("Datum " + "Gutschrift ".repeat(n)))).toBeLessThan(FAST_MS);
  expect(time(() => foreignTail("x" + " ".repeat(n) + "!"))).toBeLessThan(FAST_MS);
  expect(time(() => foreignTail("A" + " ".repeat(n) + "ABC".repeat(n)))).toBeLessThan(FAST_MS);
  expect(time(() => stripCountry("A" + " ".repeat(n) + "(x)"))).toBeLessThan(FAST_MS);
  expect(time(() => bookingLine("01.02.26" + " ".repeat(n) + "03.02.26" + " ".repeat(n) + "\n"))).toBeLessThan(FAST_MS);
  expect(time(() => bookingLine("01.02.26" + " ".repeat(n) + "x\n"))).toBeLessThan(FAST_MS);
  expect(time(() => counterparty("A" + " ".repeat(n) + "(", []))).toBeLessThan(FAST_MS);
});
