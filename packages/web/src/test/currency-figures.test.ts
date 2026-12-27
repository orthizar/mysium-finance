// Figures of a statement in another currency name that currency. Synthetic values only.
import { describe, expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { money } from "../lib/format";
import { noBalance, noMonthEnd } from "../lib/balance-gap";

// Module mocks outlive their file, so the other exports stay real.
const navigation = await import("next/navigation");
mock.module("next/navigation", () => ({ ...navigation, useRouter: () => ({ refresh() {} }) }));
const { Scan } = await import("../app/documents/[id]/scan");
const { Extraction } = await import("../app/documents/[id]/extraction");

const text = (html: string) => html.replace(/\u00a0|&nbsp;/g, " ");

describe("figures of a statement", () => {
  test("a scan's balances are in the statement's currency", () => {
    const html = text(renderToStaticMarkup(createElement(Scan, { fileId: "f", scan: { hash: "h", bookable: false, booked: false, newAccount: false }, account: "CH9300762011623852957", period: ["2025-01-01", "2025-01-31"], opening: 100000, closing: 99500, currency: "EUR" })));
    expect(html).toContain("EUR 995.00");
    expect(html).not.toContain("CHF");
  });

  test("a model's suggestion is in the currency it read", () => {
    const suggestion = { opening: 100000, closing: 99500, currency: "USD", bookings: [{ date: "2025-01-05", amount: -500, text: "Kaffee" }], checks: [], reconciled: true, model: "m" };
    const html = text(renderToStaticMarkup(createElement(Extraction, { fileId: "f", data: { canRead: "yes", job: "done", destination: "d", suggestion } })));
    expect(html).toContain("USD -5.00");
    expect(html).not.toContain("CHF");
  });

  test("what is not a currency code is written as a bare figure, not as francs", () => {
    expect(money(-500, false, "")).toBe("-5.00");
    expect(money(123456, false, "E1")).toBe("1'234.56");
  });
});

describe("why there is no balance", () => {
  const eur = { currency: "EUR", chf: null };
  const chf = { currency: "CHF", chf: "100" };

  test("a missing rate is not called a missing statement", () => {
    expect(noBalance("May 2026", [eur]).text).toContain("exchange rate");
    expect(noBalance("May 2026", [eur]).text).not.toContain("statement");
    expect(noBalance("May 2026", []).text).toContain("statement");
    expect(noBalance("May 2026", [chf]).text).toContain("statement");
  });

  test("the month-end line says which of the two it lacks", () => {
    expect(noMonthEnd(2, 2)).toContain("exchange rate");
    expect(noMonthEnd(2, 2)).not.toContain("statement");
    expect(noMonthEnd(1, 2)).toContain("statement");
    expect(noMonthEnd(0, 0)).toContain("statement");
  });
});
