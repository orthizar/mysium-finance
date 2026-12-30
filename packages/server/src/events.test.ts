import { describe, expect, test } from "bun:test";
import { contentKey, PARSERS, parseEvent } from "./events";

// Invented notification texts in the shapes PostFinance, Wallet and TWINT send (issue #189).

const NOW = Date.parse("2026-12-30T12:00:00Z");
const WHEN = "2026-12-20T12:00:00+01:00";
const read = (source: string, title: string, body: string, subtitle = "") => parseEvent({ source, title, subtitle, body, occurredAt: WHEN }, NOW);
const fields = (e: ReturnType<typeof parseEvent>) => (e && e !== "ignored" ? { notice: e.notice, amount: e.amount, currency: e.currency, merchant: e.merchant, card: e.card } : e);
const post = (title: string, body: string) => read("PostFinance", title, body);

describe("PostFinance", () => {
  test.each([
    ["CHF 12.30", "Pizzeria Roma 3000 Bern.", "CHF", 1230n, "Pizzeria Roma 3000 Bern"],
    ["CHF 12.30", "WL *EXAMPLE PURCHASE US CITY.", "CHF", 1230n, "WL *EXAMPLE PURCHASE US CITY"],
    ["USD 5.00", "PAYPAL *SHOP CH Basel.", "USD", 500n, "PAYPAL *SHOP CH Basel"],
    ["CHF 1’234.55", "LSP*Muster CH Town.", "CHF", 123455n, "LSP*Muster CH Town"],
    ["CHF 7.00", "example.ch CH Town.", "CHF", 700n, "example.ch CH Town"],
  ])("card debit %s at %s", (money, rest, currency, rappen, merchant) => {
    expect(fields(post("PostFinance Card Debit", `${money} have been charged to card 1234. ${rest}`))).toEqual({ notice: "card", amount: -rappen, currency, merchant, card: "Card 1234" });
  });

  test("debit booked and credit received; the printed balance is not used", () => {
    expect(fields(post("Debit booked", "A debit of CHF 12.30 has been booked to the account Current. Current balance: CHF 1’234.55."))).toEqual({ notice: "debit", amount: -1230n, currency: "CHF", merchant: "", card: "Account Current" });
    expect(fields(post("Credit received", "A credit of CHF 10.00 has been booked to the account Current. Current balance: CHF 1’244.55."))).toEqual({ notice: "credit", amount: 1000n, currency: "CHF", merchant: "", card: "Account Current" });
  });

  test("paying one's own card says only how much; an eBill announcement records nothing", () => {
    expect(fields(post("Credit card credit", 'Due to a payment of CHF 100.00 received, the amount available on the "1234" card is currently CHF 1’000.00.'))).toEqual({ notice: "card_credit", amount: 10000n, currency: "CHF", merchant: "", card: "" });
    expect(post("eBill: new invoice", "A new invoice from Example AG, amount: CHF 10.00, for which you entered a standing approval will be paid by the due date.")).toBe("ignored");
  });

  test.each([
    ["PostFinance Card Debit", "CHF 12.30 have been reserved on card 1234. Kiosk."],
    ["PostFinance Card Debit", "CHF 0.00 have been charged to card 1234. Kiosk."],
    ["Debit booked", "A debit of CHF 12.3.0 has been booked to the account Current. Current balance: CHF 1.00."],
    ["Login", "Your code is 123456."],
    ["Credit received", "A debit of CHF 1.00 has been booked to the account Current. Current balance: CHF 1.00."],
  ])("not guessed: %s", (title, body) => expect(post(title, body)).toBeUndefined());
});

describe("TWINT", () => {
  test("payments", () => {
    expect(fields(read("TWINT", "✅ Payment successful", "The payment of CHF 12.30 to Shop Name Town was successful"))).toEqual({ notice: "payment", amount: -1230n, currency: "CHF", merchant: "Shop Name Town", card: "TWINT" });
    expect(fields(read("TWINT", "✅ Payment successful", "The automated payment of CHF 1.00 to Parkhaus-TWINT was successful"))).toEqual({ notice: "payment", amount: -100n, currency: "CHF", merchant: "Parkhaus-TWINT", card: "TWINT" });
  });
  test("a name without an amount", () => {
    expect(fields(read("TWINT", "", "Anna has sent money."))).toEqual({ notice: "name", amount: 0n, currency: "CHF", merchant: "Anna", card: "" });
    expect(read("TWINT", "", "Anna has requested money.")).toBeUndefined();
  });
});

describe("Wallet", () => {
  test("the Wallet app's notification: card, merchant' town, canton, amount", () => {
    expect(fields(read("Wallet", "PostFinance AG", "CHF 12.30", "Coop Tankstelle' Bern, BE"))).toEqual({ notice: undefined, amount: -1230n, currency: "CHF", merchant: "Coop Tankstelle' Bern, BE", card: "PostFinance AG" });
    expect(read("Wallet", "PostFinance AG", "Your card is ready", "Apple Pay")).toBeUndefined();
  });
  test("the Transaction automation is read as before", () => {
    const e = parseEvent({ source: "wallet", occurredAt: WHEN, amount: "1.00", merchant: "Kiosk", card: "Muster Card" }, NOW);
    expect(fields(e)).toMatchObject({ amount: -100n, merchant: "Kiosk", card: "Muster Card" });
  });
});

test("the sources are a fixed list, and two notices alike but for the balance are two requests", () => {
  expect(Object.keys(PARSERS).sort()).toEqual(["postfinance", "twint", "wallet"]);
  const debit = (balance: string) => post("Debit booked", `A debit of CHF 1.00 has been booked to the account Current. Current balance: CHF ${balance}.`) as Exclude<ReturnType<typeof parseEvent>, "ignored" | undefined>;
  expect(contentKey(debit("5.00"), "s1")).not.toBe(contentKey(debit("4.00"), "s1"));
  // Keyed: the balance cannot be found by trying balances against the stored hash.
  expect(contentKey(debit("5.00"), "s1")).not.toBe(contentKey(debit("5.00"), "s2"));
});
