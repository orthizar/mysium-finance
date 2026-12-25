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

test("salary from a school or hospital is income, not the seed's expense category", () => {
  for (const counterparty of ["Schule Musterdorf", "Spital Muster AG"]) {
    const rows = ["01", "02", "03", "04"].map((m) => ({ amount: 400000, counterparty, month: `2025-${m}` }));
    const pay = salarySources(rows);
    expect(ruleLabel(t({ counterparty, amount: 400000 }), [], [], [], pay)?.category).toBe("income.salary");
  }
});

test("salary detection leaves refunds, payments, cash, savings and user rules alone", () => {
  const pay = new Set(["SPITAL MUSTER", "COOP", "BARGELD EINZAHLUNG", "REVOLUT"]);
  const label = (counterparty: string, amount: number, rules: Parameters<typeof ruleLabel>[1] = []) =>
    ruleLabel(t({ counterparty, amount }), rules, [], [], pay)?.category;
  expect(label("Spital Muster AG", 4000)).toBe("health.medical"); // small refund from the employer
  expect(label("Spital Muster AG", -400000)).toBe("health.medical");
  expect(label("Coop Bern", 2000)).toBe("food.groceries");
  expect(label("Dental Muster", 90000)).toBe("health.dental"); // large refund, not a salary source
  expect(label("Bargeld Einzahlung", 90000)).toBe("other.cash");
  expect(label("Revolut", 90000)).toBe("savings.external");
  expect(label("Spital Muster AG", 400000, [{ field: "merchant", pattern: "SPITAL", category_id: "income.other" }])).toBe("income.other");
});

test("recurring insurer, tax office and shop refunds stay refunds unless the booking says it is pay", () => {
  const cases = [["Helsana Versicherungen", "health.insurance"], ["Steueramt Musterdorf", "finance.taxes"], ["Galaxus", "shopping.general"], ["Coop Bern", "food.groceries"], ["Migros Bern", "food.groceries"], ["IKEA", "housing.furnishing"], ["Jumbo", "housing.furnishing"], ["Apotheke Muster", "health.pharmacy"]] as const;
  for (const [counterparty, category] of cases) {
    const rows = ["01", "02", "03", "04"].map((m) => ({ amount: 90000, counterparty, month: `2025-${m}` }));
    const pay = salarySources(rows);
    const label = (text: string, details: string[] = []) => ruleLabel(t({ counterparty, amount: 90000, text, details }), [], [], [], pay)?.category;
    expect(label("GUTSCHRIFT")).toBe(category);
    expect(label("GUTSCHRIFT", ["Lohnsteuer Rückerstattung"])).toBe(category);
    for (const marker of ["Monatslohn", "Salär", "SALAER", "Gehalt", "Salaire", "Stipendio", "Lohnzahlung"]) {
      expect(label("GUTSCHRIFT", [`${marker} Januar`])).toBe("income.salary");
    }
  }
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

test("no seed files money out under an income category; a user rule still may", () => {
  for (const counterparty of ["ZINSABSCHLUSS", "Ausschüttung Muster Fonds"]) {
    expect(ruleLabel(t({ counterparty, amount: -500 }), [], [], [])).toBeUndefined();
    expect(ruleLabel(t({ counterparty, amount: 500 }), [], [], [])?.category).toBe("income.interest");
  }
  // A salary clawback is a person's call: no layer guesses it, their rule decides it.
  const pay = new Set(["MUSTER"]);
  const back = t({ counterparty: "Muster AG", amount: -100000, text: "LOHN RÜCKFORDERUNG" });
  expect(ruleLabel(back, [], [], [], pay)).toBeUndefined();
  expect(ruleLabel(back, [{ field: "merchant", pattern: "MUSTER", category_id: "income.salary" }], [], [])?.category).toBe("income.salary");
});

test("the classifier does not file money out under an income category", () => {
  const c = new Classifier();
  for (let i = 0; i < 5; i++) c.train(t({ counterparty: "Muster AG", text: "ZAHLUNG", amount: 400000 }), "income.salary");
  c.train(t({ counterparty: "Pizzeria Roma", text: "KAUF" }), "food.restaurants");
  expect(c.predict(t({ counterparty: "Muster AG", text: "ZAHLUNG", amount: -400000 }))).toBeUndefined();
  expect(c.predict(t({ counterparty: "Muster AG", text: "ZAHLUNG", amount: 400000 }))?.category).toBe("income.salary");
});
