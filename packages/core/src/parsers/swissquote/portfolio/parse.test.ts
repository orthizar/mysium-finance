import { expect, test } from "bun:test";
import type { PdfText, Word } from "../../../pdf";
import { parsePortfolio } from ".";
import fixture from "./fixtures/statement.words.json";

const words = fixture.words as Word[];
const run = (ws: Word[]) => parsePortfolio({ pages: fixture.pages, words: ws } as PdfText);
/** Replace the text of the page-3 word at this baseline and right edge. */
const set = (ws: Word[], y: number, x1: number, text: string) => ws.map((w) => (w.page === 3 && w.y1 === y && w.x1 === x1 ? { ...w, text, x0: x1 - text.length * 4 } : w));
const coin = (r: ReturnType<typeof run>) => r.holdings.find((h) => h.name === "SWQ")!;
/** The coin row with its units, price and value, and the totals that follow from the value. */
const withCoin = (units: string, price: string, value: string, assets: string) =>
  [[223, 630, units], [223, 693, price], [223, 779, value], [239, 779, value], [507, 777, assets]].reduce((ws, [y, x1, t]) => set(ws, y as number, x1 as number, t as string), words);

test("positions are filed under the account number, which an e-tax statement names too, not the IBAN", () => {
  expect(run(words).account).toBe("1234567");
});

test("a coin's units × price must give its value to the printed precision", () => {
  // 2.3 units at 500 francs are 1150.00: 1170.00 is within a twentieth of a unit, but not rounding.
  const r = run(withCoin("2.3000", "500.000000", "1'170.00", "2'365.00"));
  expect(r.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(["positions whose units × price differ from the value"]);
});

test("units printed too rounded to revalue keep the printed value: no price can apply to them", () => {
  const r = run(withCoin("2.3", "500.000000", "1'150.00", "2'345.00"));
  expect(r.reconciled).toBe(true);
  expect(coin(r)).toMatchObject({ isin: "crypto-value:SWQ", value: 115000 });
  expect(coin(run(words)).isin).toBe("crypto:SWQ");
});

test("two rows of one ISIN are one position", () => {
  const again = words.filter((w) => w.page === 3 && w.y1 === 305).map((w) => ({ ...w, y0: w.y0 + 12, y1: w.y1 + 12 }));
  const r = run(set(set([...words, ...again], 335, 779, "200.00"), 507, 777, "1'320.00"));
  expect(r.reconciled).toBe(true);
  expect(r.holdings.filter((h) => h.isin === "CH0000000001")).toMatchObject([{ units: 4, value: 20000, price: 50 }]);
});
