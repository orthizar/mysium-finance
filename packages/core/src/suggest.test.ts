import { describe, expect, test } from "bun:test";
import type { Inference, Request } from "./inference";
import { askCategories, askStatement, categorySuggestionsOn, categorySwitch, measureCategories, printedAmounts, type Labelled } from "./suggest";

// Synthetic data only; the model is an in-process fake.
const fake = (answer: (req: Request) => unknown): Inference => ({
  id: "ollama",
  complete: async (req) => ({ json: answer(req), model: "fake" }),
  available: async () => true,
});

test("category suggestions are off unless the switch names the configured model and prompt", () => {
  const env = { FINANCE_LLM_PROVIDER: "ollama", FINANCE_LLM_BASE_URL: "http://127.0.0.1:1", FINANCE_LLM_MODEL: "m" };
  expect(categorySuggestionsOn({})).toBe(false);
  expect(categorySuggestionsOn(env)).toBe(false);
  expect(categorySuggestionsOn({ ...env, FINANCE_LLM_CATEGORY_SUGGESTIONS: "true" })).toBe(false);
  const set = { ...env, FINANCE_LLM_CATEGORY_SUGGESTIONS: categorySwitch("ollama", "m") };
  expect(categorySuggestionsOn(set)).toBe(true);
  expect(categorySuggestionsOn({ ...set, FINANCE_LLM_MODEL: "other" })).toBe(false);
});

test("answers out of range, unsure or repeated are dropped", async () => {
  const inference = fake(() => ({ answers: [{ n: 0, category: "food.bakery" }, { n: 0, category: "food.groceries" }, { n: 1, category: "" }, { n: 7, category: "food.bakery" }, { n: -1, category: "food.bakery" }] }));
  const t = { amount: -500, text: "x", counterparty: "Muster Beck", hint: null };
  expect((await askCategories(inference, [t, t])).categories).toEqual(["food.bakery", undefined]);
});

test("an income category for money out is dropped", async () => {
  const inference = fake(() => ({ answers: [{ n: 0, category: "income.salary" }, { n: 1, category: "income.salary" }] }));
  const t = { amount: -500, text: "x", counterparty: "Muster AG", hint: null };
  expect((await askCategories(inference, [t, { ...t, amount: 500 }])).categories).toEqual([undefined, "income.salary"]);
});

describe("measurement", () => {
  // Merchants no rule knows, each seen once: the classifier has nothing to go on.
  const word = (i: number) => String.fromCharCode(65 + (i % 26), 65 + (Math.floor(i / 26) % 26), 65 + (i % 7), 88);
  const data: Labelled[] = Array.from({ length: 300 }, (_, i) => ({ amount: -1000, counterparty: `Qq${word(i)}`, text: "Kauf", hint: null, category: i % 5 && i % 2 ? "leisure.hobbies" : "personal.gifts" }));
  const answering = (right: boolean) =>
    fake((req) => ({ answers: req.prompt.split("\n").slice(1, -1).map((l) => ({ n: (JSON.parse(l) as { n: number }).n, category: right ? "personal.gifts" : "food.bakery" })) }));

  test("a model that is right where the classifier is silent passes", async () => {
    const m = await measureCategories(answering(true), data);
    expect(m.heldOut).toBe(60);
    expect(m.classifier.answered).toBe(0);
    expect(m.passed).toBe(true);
  });
  test("a model that hardly answers does not, however right", async () => {
    const once = fake((req) => ({ answers: [{ n: (JSON.parse(req.prompt.split("\n")[1]!) as { n: number }).n, category: "personal.gifts" }] }));
    const m = await measureCategories(once, data);
    expect(m.model).toEqual({ asked: 60, answered: 1, correct: 1 });
    expect(m.passed).toBe(false);
  });
  test("a wrong model, or too little data, does not", async () => {
    expect((await measureCategories(answering(false), data)).passed).toBe(false);
    expect((await measureCategories(answering(true), data.slice(0, 100))).passed).toBe(false);
  });
});

describe("statement reading", () => {
  const word = (text: string, y: number) => ({ page: 1, text, x0: 10, y0: y, x1: 200, y1: y + 10 });
  const pdf = { pages: [{ width: 595, height: 842 }], words: [word("Anfangssaldo 1'000.00", 10), word("02.01.2025 Pizzeria Roma 25.50", 30), word("Schlusssaldo 974.50", 50)] };
  const answer = { opening: 100000, closing: 97450, currency: "chf", bookings: [{ date: "2025-01-02", amount: -2550, text: "Pizzeria Roma" }] };

  test("figures that add up and are printed pass the host's checks", async () => {
    expect((await askStatement(fake(() => answer), pdf)).reconciled).toBe(true);
  });
  test("a supported currency passes, another one does not", async () => {
    expect((await askStatement(fake(() => ({ ...answer, currency: "EUR" })), pdf)).reconciled).toBe(true);
    const r = await askStatement(fake(() => ({ ...answer, currency: "JPY" })), pdf);
    expect(r.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(["currency is one of CHF, EUR, USD, GBP"]);
  });
  test("invented figures that add up do not", async () => {
    const r = await askStatement(fake(() => ({ ...answer, closing: 90000, bookings: [{ date: "2025-13-02", amount: -10000, text: "x" }] })), pdf);
    expect(r.reconciled).toBe(false);
    expect(r.bookings[0]!.date).toBeNull();
  });
  test("figures that do not add up do not", async () => {
    expect((await askStatement(fake(() => ({ ...answer, closing: 100000 })), pdf)).reconciled).toBe(false);
  });
  test("no statement in the document is an answer, not a failure", async () => {
    const r = await askStatement(fake(() => ({ ...answer, bookings: [] })), pdf);
    expect(r).toMatchObject({ bookings: [], checks: [], reconciled: false });
  });
  test("nothing is sent for an empty document", async () => {
    let calls = 0;
    await expect(askStatement(fake(() => calls++), { pages: [], words: [] })).rejects.toThrow("no readable text");
    expect(calls).toBe(0);
  });
  test("amounts with grouped thousands are read", () => {
    expect([...printedAmounts(["Saldo 12 345.00 und 1'000.05-"])]).toEqual(expect.arrayContaining([1234500, 100005]));
  });
});

test("amounts are found in linear time, also in a long run of digits", async () => {
  const { printedAmounts } = await import("./suggest");
  expect([...printedAmounts(["Total 1'234.50 und 7.05"])].sort((a, b) => a - b)).toEqual([705, 123450]);
  const started = performance.now();
  printedAmounts(["0".repeat(200_000)]);
  expect(performance.now() - started).toBeLessThan(1000);
});
