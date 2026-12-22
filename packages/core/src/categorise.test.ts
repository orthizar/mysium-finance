import { expect, test } from "bun:test";
import { Classifier, merchantKey, ruleLabel, salarySources } from "./categorise";

const t = (o: Partial<Parameters<typeof ruleLabel>[0]>) => ({ id: "1", amount: -1000, text: "", details: [], counterparty: "", hint: null, ...o });

test("merchantKey collapses chains and store numbers", () => {
  expect(merchantKey("Coop-1997 Bern T Bern")).toBe("COOP");
  expect(merchantKey("COOP PRONTO AG BERN")).toBe("COOP PRONTO");
  expect(merchantKey("LSP*Pizzeria Roma Bern")).toBe("PIZZERIA ROMA");
});

test("layers: transfer, user rule, seed, hint", () => {
  expect(ruleLabel(t({ text: "LADUNG KREDITKARTENKONTO" }), [], [], [])?.category).toBe("transfer.card");
  expect(ruleLabel(t({ text: "KONTOÜBERTRAG AUF" }), [], [], [])?.category).toBe("transfer.own");
  expect(ruleLabel(t({ counterparty: "MUSTER, ANNA" }), [], ["MUSTER ANNA"], [])?.category).toBe("transfer.own");
  expect(ruleLabel(t({ counterparty: "Pizzeria Roma" }), [{ field: "merchant", pattern: "PIZZERIA ROMA", category_id: "food.restaurants" }], [], [])?.source).toBe("rule");
  expect(ruleLabel(t({ counterparty: "Migros MM Bern" }), [], [], [])?.category).toBe("food.groceries");
  expect(ruleLabel(t({ counterparty: "Unknown Place", hint: "Restaurants, Bars" }), [], [], [])?.category).toBe("food.restaurants");
  expect(ruleLabel(t({ counterparty: "Something" }), [], [], [])).toBeUndefined();
});

test("own names with umlauts or accents mark a transfer between own accounts", () => {
  expect(ruleLabel(t({ counterparty: "Müller Anna" }), [], ["MÜLLER ANNA"], [])?.category).toBe("transfer.own");
  expect(ruleLabel(t({ counterparty: "MÜLLER, ANNA" }), [], ["MÜLLER ANNA"], [])?.category).toBe("transfer.own");
  expect(ruleLabel(t({ counterparty: "Rénée Muster" }), [], ["RÉNÉE MUSTER"], [])?.category).toBe("transfer.own");
  // a decomposed accent (u + combining diaeresis) matches the composed form
  expect(ruleLabel(t({ counterparty: "Mu\u0308ller Anna" }), [], ["MÜLLER ANNA"], [])?.category).toBe("transfer.own");
  expect(ruleLabel(t({ counterparty: "Müller Anna" }), [], ["MUSTER ANNA"], [])).toBeUndefined();
});

test("salary needs four months over CHF 500", () => {
  const rows = ["01", "02", "03", "04"].map((m) => ({ amount: 400000, counterparty: "Employer AG", month: `2025-${m}` }));
  expect(salarySources(rows).has("EMPLOYER")).toBe(true);
  expect(salarySources(rows.slice(0, 3)).size).toBe(0);
});

test("classifier generalises from merchant tokens", () => {
  const c = new Classifier();
  for (let i = 0; i < 5; i++) {
    c.train(t({ counterparty: "Pizzeria Roma Bern", text: "KAUF" }), "food.restaurants");
    c.train(t({ counterparty: "Coop Bern", text: "KAUF" }), "food.groceries");
  }
  const p = c.predict(t({ counterparty: "Pizzeria Napoli", text: "KAUF" }))!;
  expect(p.category).toBe("food.restaurants");
  expect(p.confidence).toBeGreaterThan(0.6);
});

test("a classifier that has seen one category says nothing", () => {
  const c = new Classifier();
  for (let i = 0; i < 5; i++) c.train(t({ counterparty: "Apotheke Muster", text: "KAUF" }), "health.pharmacy");
  expect(c.predict(t({ counterparty: "Muster AG", text: "LOHN", amount: 200000 }))).toBeUndefined();
});

test("money in is a refund by the classifier only from a merchant booked in that category", () => {
  const c = new Classifier();
  for (let i = 0; i < 5; i++) c.train(t({ counterparty: "Apotheke Muster", text: "KAUF" }), "health.pharmacy");
  c.train(t({ counterparty: "Pizzeria Roma", text: "KAUF" }), "food.restaurants");
  expect(c.predict(t({ counterparty: "Beispiel AG", text: "LOHN", amount: 500000 }))).toBeUndefined();
  expect(c.predict(t({ counterparty: "Pizzeria Roma", text: "GUTSCHRIFT", amount: 1500 }))?.category).toBe("food.restaurants");
});
