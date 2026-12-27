import { expect, test } from "bun:test";
import { anonymise } from "../../../anonymise";
import { ruleLabel } from "../../../categorise";
import { counterparty } from "../../../counterparty";
import type { PdfText } from "../../../pdf";
import type { ParsedStatement } from "../../common";
import { parse } from "../..";
import { byCurrency, monthly, overview, type Booking } from "../../../test-support/yuh-layout";
import { parser } from ".";

const run = (pdf: PdfText) => parse("yuh", pdf) as ParsedStatement;
const failing = (pdf: PdfText) => run(pdf).checks.filter((c) => !c.ok).map((c) => c.name);

const PAGE_1: Booking[] = [
  { date: "02.03.2026", desc: ["Zahlung mit Debitkarte - Pizzeria Roma Musterstrasse 1 8000", "Zürich"], amount: "-45.50" },
  { date: "03.03.2026", desc: ["Transfer - BEISPIEL BEAT", "CH5604835012345678009", "PostFinance AG"], amount: "1200.00" },
  { date: "04.03.2026", desc: ["Kauf - 1.5000 Muster World ETF"], amount: "-300.00" },
];
const PAGE_2: Booking[] = [
  { date: "20.03.2026", desc: ["Transfer - TWINT booking id 123456789012 -", "MUSTER ANNA +41000000000"], amount: "-12.00" },
  { date: "21.03.2026", desc: ["Transfer"], amount: "-100.00" },
  { date: "22.03.2026", desc: ["Dividende - 2.0 Muster World ETF"], amount: "4.20" },
  { date: "23.03.2026", desc: ["Habenzinsen"], amount: "0.30" },
];
const month = () => monthly({ opening: "1000.00", pages: [PAGE_1, PAGE_2] });
const drop = (pdf: PdfText, keep: (w: PdfText["words"][number]) => boolean): PdfText => ({ ...pdf, words: pdf.words.filter(keep) });
const change = (pdf: PdfText, from: string, to: string, page: number): PdfText => ({
  ...pdf,
  words: pdf.words.map((w) => (w.page === page && w.text === from ? { ...w, text: to } : w)),
});

test("a monthly statement over two pages reconciles, with each description on its row", () => {
  const s = run(month());
  expect(failing(month())).toEqual([]);
  expect(s.account).toBe("CH9300762011623852957");
  expect([s.periodStart, s.periodEnd, s.opening, s.closing]).toEqual(["2026-03-01", "2026-03-31", 100000, 174700]);
  expect(s.txns.map((t) => [t.text, t.amount])).toEqual([
    ["Pizzeria Roma Musterstrasse 1 8000 Zürich", -4550],
    ["BEISPIEL BEAT", 120000],
    ["Kauf - 1.5000 Muster World ETF", -30000],
    ["MUSTER ANNA +41000000000", -1200],
    ["Transfer", -10000],
    ["Dividende - 2.0 Muster World ETF", 420],
    ["Habenzinsen", 30],
  ]);
});

test("securities, income, currency exchanges and transfers to one's own accounts are filed as such", () => {
  const labels = run(month()).txns.map(
    (t, i) => ruleLabel({ id: String(i), amount: t.amount, text: t.text, details: t.details, counterparty: counterparty(t.text, t.details), hint: t.categoryHint ?? null }, [], [], ["CH5604835012345678009"])?.category,
  );
  expect(labels.slice(1, 3)).toEqual(["transfer.own", "savings.funds"]);
  expect(labels.slice(4)).toEqual(["transfer.own", "income.interest", "income.interest"]);
});

test("a monthly statement in another currency is read in it", () => {
  const pdf = monthly({ currency: "EUR", opening: "1000.00", pages: [PAGE_1] });
  expect(failing(pdf)).toEqual([]);
  const s = run(pdf);
  expect(s.currency).toBe("EUR");
  expect(s.txns.map((t) => t.currency)).toEqual(["EUR", "EUR", "EUR"]);
});

test("a currency outside the list does not reconcile", () => {
  expect(failing(monthly({ currency: "JPY", opening: "1000.00", pages: [PAGE_1] }))).toEqual(["each currency section in its own supported currency"]);
});

test("a missing row, page or balance fails", () => {
  expect(run(drop(month(), (w) => !(w.page === 2 && w.text === "45.50"))).reconciled).toBe(false);
  expect(run(drop(month(), (w) => w.page !== 3)).reconciled).toBe(false);
  expect(failing(drop(month(), (w) => !w.text.startsWith("Neuer Saldo")))).toContain("opening balance, totals and closing balance found");
});

test("a page carry-over that does not match fails", () => {
  expect(failing(change(month(), "1'854.50", "1'854.60", 3))).toContain("page carry-overs that do not match");
});

test("a description line that cannot be given to one row fails instead of being guessed", () => {
  const pdf = month();
  pdf.words.push({ page: 2, text: "Vorlage Kiosk", x0: 126, x1: 180, y0: 256, y1: 264 });
  expect(failing(pdf)).toContain("lines that could not be read");
});

const SECTIONS = [
  { currency: "CHF", opening: "500.00", bookings: PAGE_1 },
  { currency: "USD", opening: "0.00", bookings: [{ date: "05.03.2026", desc: ["Transfer"], amount: "25.00" }] },
];

test("an overview gives one statement per currency, and any failing section fails it", () => {
  const s = run(overview(SECTIONS));
  expect(failing(overview(SECTIONS))).toEqual([]);
  expect(s.txns.map((t) => t.amount)).toEqual([-4550, 120000, -30000]);
  expect(s.others!.map((o) => [o.currency, o.opening, o.closing, o.txns.map((t) => [t.currency, t.amount, t.categoryHint])])).toEqual([["USD", 0, 2500, [["USD", 2500, "Yuh Währungstausch"]]]]);
  expect(run(change(overview(SECTIONS), "25.00 05.03.2026", "26.00 05.03.2026", 3)).reconciled).toBe(false);
  expect(s.txns[0]!.text).toBe("Pizzeria Roma Musterstrasse 1 8000 Zürich");
  expect(failing(change(overview(SECTIONS), "25.00 05.03.2026", "26.00 05.03.2026", 3))).toContain("USD: credits = Total Gutschrift");
});

test.each([["monthly", month()], ["overview", overview(SECTIONS)]] as const)("the anonymiser keeps a %s statement reconciling and drops the names", (_, pdf) => {
  const out = anonymise(pdf, "yuh.statement", 3);
  expect(parse("yuh", out.fixture)?.reconciled).toBe(true);
  expect(out.fixture.words.map((w) => w.text).join(" ")).not.toContain("World ETF");
});

/** How a booking of this description and amount is filed, as the parser describes it. */
const filed = (desc: string, amount: string) => {
  const t = run(monthly({ opening: "5000.00", pages: [[{ date: "02.03.2026", desc: [desc], amount }]] })).txns[0]!;
  const cp = counterparty(t.text, t.details);
  return { counterparty: cp, category: ruleLabel({ id: "1", amount: t.amount, text: t.text, details: t.details, counterparty: cp, hint: t.categoryHint ?? null }, [], [], [])?.category };
};

test("a comma-grouped quantity is still a securities line", () => {
  expect(filed("Kauf - 1,000 Muster Shell ETF", "-100.00").category).toBe("savings.funds");
  expect(filed("Verkauf - 1,250.5 Muster Shell ETF", "100.00").category).toBe("savings.funds");
});

test("a negative dividend line never reaches the merchant rules", () => {
  expect(filed("Dividende - 2.0 Shell PLC", "-1.20").category).toBe("savings.funds");
  expect(filed("Dividende - 2.0 Shell PLC", "1.20").category).toBe("income.interest");
});

const perCurrency = () =>
  byCurrency([
    { currency: "CHF", opening: "45.50", bookings: [{ date: "02.03.2026", desc: ["Zahlung an", "BEISPIEL BEAT", "CH5604835012345678009", "PostFinance AG"], amount: "-45.50" }] },
    { currency: "USD", opening: "3.00", bookings: [] },
    { currency: "EUR", opening: "1.00", bookings: [] },
  ]);

test("the statement with a section per currency in mixed case is claimed and reconciles", () => {
  expect(parser.detect({ name: "Account_Statement.pdf", mime: "application/pdf", pdf: perCurrency() })?.confidence).toBe(0.9);
  expect(failing(perCurrency())).toEqual([]);
  const s = run(perCurrency());
  expect([s.opening, s.closing]).toEqual([4550, 0]);
  expect(s.txns.map((t) => [t.text, t.amount])).toEqual([["BEISPIEL BEAT", -4550]]);
  expect(counterparty(s.txns[0]!.text, s.txns[0]!.details)).toBe("BEISPIEL BEAT");
  expect(s.txns[0]!.details.join(" ")).toContain("CH5604835012345678009");
});

test("its opening and closing rows, summary and page 1 figures all gate it", () => {
  expect(run(change(perCurrency(), "3.00 USD", "4.00 USD", 1)).reconciled).toBe(false);
  expect(run(drop(perCurrency(), (w) => !(w.page === 2 && w.text === "Schlussbilanz"))).reconciled).toBe(false);
  const pdf = perCurrency();
  const debit = { ...pdf, words: pdf.words.map((w) => (w.page === 2 && w.x0 === 282 && w.text === "45.50" ? { ...w, text: "45.60" } : w)) };
  expect(run(debit).reconciled).toBe(false);
  expect(run(change(perCurrency(), "Anfangsbestand", "Sonstiges", 2)).reconciled).toBe(false);
});

test("the anonymiser keeps the per-currency statement reconciling and drops the names", () => {
  const out = anonymise(perCurrency(), "yuh.statement", 3);
  expect(parse("yuh", out.fixture)?.reconciled).toBe(true);
  expect(out.fixture.words.map((w) => w.text).join(" ")).not.toContain("BEAT");
});

test("a count among the checks is not mistaken for one of the document's amounts", () => {
  // Four pages, and four Rappen in another currency.
  const pdf = byCurrency([
    { currency: "CHF", opening: "45.50", bookings: [{ date: "02.03.2026", desc: ["Zahlung an", "BEISPIEL BEAT"], amount: "-45.50" }] },
    { currency: "USD", opening: "0.04", bookings: [] },
    { currency: "EUR", opening: "1.00", bookings: [] },
  ]);
  expect(() => anonymise(pdf, "yuh.statement", 3)).not.toThrow();
});

test.each(["Zahlung Miete","Gutschrift Muster AG", "TWINT booking id 123456789012 -"])("the counterparty of a transfer %p is not the word Transfer", (who) => {
  expect(filed(`Transfer - ${who}`, "-10.00").counterparty).toBe(who);
});

test("a section with no movement and zero balances is only coverage", () => {
  const s = run(overview([SECTIONS[0]!, { currency: "EUR", opening: "0.00", bookings: [] }, { currency: "USD", opening: "3.00", bookings: [] }]));
  expect(s.reconciled).toBe(true);
  expect(s.coverageOnly).toBeUndefined();
  expect(s.others!.map((o) => [o.currency, o.coverageOnly])).toEqual([["EUR", true], ["USD", undefined]]);
});

test("the anonymiser rewrites page 1's balances of an overview that ends its sections with a total", () => {
  const pdf = overview(SECTIONS);
  pdf.words.push({ page: 1, text: "Endsaldo aufgeteilt auf alle Währungen", x0: 32, x1: 180, y0: 312, y1: 320 });
  ["1'354.50", "CHF", "25.00", "USD"].forEach((text, i) => pdf.words.push({ page: 1, text, x0: 32 + 60 * i, x1: 70 + 60 * i, y0: 352, y1: 360 }));
  expect(failing(pdf)).toEqual([]);
  const out = anonymise(pdf, "yuh.statement", 3);
  expect(parse("yuh", out.fixture)?.reconciled).toBe(true);
});
