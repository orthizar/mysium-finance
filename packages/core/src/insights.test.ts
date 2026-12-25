import { expect, test } from "bun:test";
import { acceptInsights, chf, divRound, citesOnlyEvidence, citedNumbers, computeAggregates, percent, type MonthCategory } from "./insights";

const rows: MonthCategory[] = [
  { month: "2025-01", category: "food.groceries", amount: -40000 },
  { month: "2025-02", category: "food.groceries", amount: -42000 },
  { month: "2025-03", category: "food.groceries", amount: -38000 },
  { month: "2025-04", category: "food.groceries", amount: -60000 },
  { month: "2025-04", category: "housing.rent", amount: -150000 },
  { month: "2025-03", category: "housing.rent", amount: -150000 },
  { month: "2025-04", category: "income.salary", amount: 500000 },
  { month: "2025-04", category: "transfer.own", amount: -100000 },
];

test("chf and percent use integers", () => {
  expect(chf(123450)).toBe("1234.50");
  expect(chf(5)).toBe("0.05");
  expect(percent(1, 3)).toBe(33);
  expect(percent(1, 2)).toBe(50);
  expect(percent(1, 0)).toBe(0);
});

test("aggregates exclude transfers and compare with the baseline", () => {
  const a = computeAggregates(rows, "2025-04");
  const by = Object.fromEntries(a.facts.map((f) => [f.id, f]));
  expect(by["spend.total"]!.numbers[0]).toBe("2100.00");
  expect(by["category.top.1"]!.statement).toContain("Housing");
  expect(by["category.change.food"]!.numbers[0]).toBe("600.00");
  expect(by["income.balance"]!.numbers).toEqual(["5000.00", "2900.00"]);
});

test("empty month yields no facts", () => {
  expect(computeAggregates(rows, "2026-01").facts).toEqual([]);
  expect(() => computeAggregates(rows, "2025-13")).toThrow();
});

test("insights citing numbers outside the evidence are discarded", () => {
  const agg = computeAggregates(rows, "2025-04");
  const t = (text: string, ...factIds: string[]) => ({ text, factIds });
  const r = acceptInsights(
    [
      t("Spending was CHF 2'100 this month.", "spend.total"),
      t("Spending was CHF 2100.00, mostly Housing.", "spend.total"),
      t("You spent CHF 9999.00.", "spend.total"),
      t("Spending rose 77%.", "spend.total"),
      t("Looks fine.", "spend.total"),
    ],
    agg,
  );
  expect(r.kept).toEqual(["Spending was CHF 2'100 this month.", "Spending was CHF 2100.00, mostly Housing.", "Looks fine."]);
  expect(r.discarded.length).toBe(2);
  expect(acceptInsights([t("Looks fine.", "spend.total")], { ...agg, facts: [] }).kept).toEqual([]);
  expect(citedNumbers("CHF 1’234.50 and 3")).toEqual(["1234.50", "3"]);
});

test("a number cited against the wrong fact is discarded", () => {
  const agg = computeAggregates(rows, "2025-04");
  // 5000.00 is the income fact's number, not the spending total's.
  const r = acceptInsights(
    [
      { text: "Spending was CHF 5000.00.", factIds: ["spend.total"] },
      { text: "Income was CHF 5000.00.", factIds: ["income.balance"] },
      { text: "Spending was CHF 2100.00 against CHF 5000.00 income.", factIds: ["spend.total", "income.balance"] },
      { text: "Spending was CHF 2100.00.", factIds: [] },
      { text: "Spending was CHF 2100.00.", factIds: ["nope"] },
    ],
    agg,
  );
  expect(r.kept).toEqual(["Income was CHF 5000.00.", "Spending was CHF 2100.00 against CHF 5000.00 income."]);
  expect(r.discarded.length).toBe(3);
});

test("only the aggregate's own months are ignored as dates", () => {
  const spend = computeAggregates(rows, "2025-04").facts.filter((f) => f.id === "spend.total");
  const months = ["2025-04", "2025-03", "2025-02", "2025-01"];
  expect(spend[0]!.numbers).toEqual(["2100.00"]);
  expect(citesOnlyEvidence("Spending in 2025-04 was CHF 2100.00.", spend, months)).toBe(true);
  expect(citesOnlyEvidence("Spending in 2025-04 was CHF 2100.00.", spend)).toBe(false); // no months passed
  expect(citesOnlyEvidence("Spending in 2024-04 was CHF 2100.00.", spend, months)).toBe(false);
  expect(citesOnlyEvidence("Spending in 2025 was CHF 2100.00.", spend, months)).toBe(false);
  expect(citesOnlyEvidence("Spending was CHF 2100.00 in month 4.", spend, months)).toBe(false);
  expect(citesOnlyEvidence("Spending was CHF 9999-12.", spend, months)).toBe(false);
  expect(citesOnlyEvidence("Spending was CHF 2100.00 in 9999-12.", spend, months)).toBe(false);
});

test("quantity words and wording the facts do not state are refused", () => {
  const agg = computeAggregates(rows, "2025-04");
  const ok = (text: string, id: string) => acceptInsights([{ text, factIds: [id] }], agg).kept.length === 1;
  for (const w of ["Spending doubled.", "Rent tripled.", "You saved half your income.", "Spending was twice as high.", "A quarter of it was food.", "Spending grew tenfold."])
    expect(ok(w, "spend.total")).toBe(false);
  expect(ok("You saved half your income.", "income.balance")).toBe(false);
  // direction must agree with the fact: income.balance says "kept", not "overspent"
  expect(ok("Income was CHF 5000.00; kept CHF 2900.00.", "income.balance")).toBe(true);
  expect(ok("Income was CHF 5000.00; overspent CHF 2900.00.", "income.balance")).toBe(false);
  // spend.vs-baseline says "above"
  const vs = acceptInsights([{ text: "Spending was CHF 2100.00, below the mean.", factIds: ["spend.total"] }], agg);
  expect(vs.kept).toEqual([]);
  const food = agg.facts.find((f) => f.id === "category.change.food")!;
  expect(food.statement).toContain("above");
  expect(ok("Food was CHF 600.00, 50% above its mean of CHF 400.00.", "category.change.food")).toBe(true);
  expect(ok("Food was CHF 600.00, 50% below its mean of CHF 400.00.", "category.change.food")).toBe(false);
  expect(ok("Food was CHF 600.00, 50% more than usual.", "category.change.food")).toBe(true);
  expect(ok("Food was CHF 600.00, 50% less than usual.", "category.change.food")).toBe(false);
});

test("units, signs and ranks: only the evidence's own unit and sign pass", () => {
  const agg = computeAggregates(rows, "2025-04");
  const ok = (text: string, id: string) => acceptInsights([{ text, factIds: [id] }], agg).kept.length === 1;
  const top = agg.facts.find((f) => f.id === "category.top.1")!;
  expect(top.numbers).toEqual(["1500.00"]);
  expect(top.percents).toEqual(["71"]);
  expect(ok("Housing was CHF 1500, 71% of spending.", "category.top.1")).toBe(true);
  expect(ok("Housing was CHF 1500, 71 of spending.", "category.top.1")).toBe(false); // percent without %
  expect(ok("Housing was CHF 71.", "category.top.1")).toBe(false); // percent used as francs
  expect(ok("Housing was 71% and CHF 1500, number 1.", "category.top.1")).toBe(false); // rank is not evidence
  expect(ok("Housing was 1 CHF 1500.", "category.top.1")).toBe(false);
  expect(ok("Food was 1 CHF 200.", "spend.total")).toBe(false);
  expect(ok("Spending was CHF 2100, -71%.", "category.top.1")).toBe(false);
  expect(ok("Spending was CHF -2100.00.", "spend.total")).toBe(false);
  expect(ok("Spending was −2100.00.", "spend.total")).toBe(false);
  // counts need "month(s)"
  expect(agg.facts.find((f) => f.id === "spend.vs-baseline")!.counts).toEqual(["3"]);
  expect(ok("Spending was CHF 1100.00 above the mean of the previous 3 months.", "spend.vs-baseline")).toBe(false); // wrong amount
  expect(ok("Spending was 3 above the mean.", "spend.vs-baseline")).toBe(false);
});

test("comma thousands are discarded, apostrophes are accepted", () => {
  const agg = computeAggregates([{ month: "2025-04", category: "housing.rent", amount: -123450 }], "2025-04");
  const ok = (text: string) => acceptInsights([{ text, factIds: ["spend.total"] }], agg).kept.length === 1;
  expect(ok("Spending was CHF 1'234.50.")).toBe(true);
  expect(ok("Spending was CHF 1234.50.")).toBe(true);
  expect(ok("Spending was CHF 1,234.50.")).toBe(false);
});

test("baseline and January rollover", () => {
  const a = computeAggregates([{ month: "2025-01", category: "food.groceries", amount: -10000 }], "2025-01");
  expect(a.baselineMonths).toEqual(["2024-12", "2024-11", "2024-10"]);
  expect(computeAggregates([], "2025-03").baselineMonths).toEqual(["2025-02", "2025-01", "2024-12"]);
  const b = computeAggregates(
    [
      { month: "2024-12", category: "food.groceries", amount: -20000 },
      { month: "2024-10", category: "food.groceries", amount: -30000 },
      { month: "2025-01", category: "food.groceries", amount: -10000 },
    ],
    "2025-01",
  );
  const vs = b.facts.find((f) => f.id === "spend.vs-baseline")!;
  expect(vs.counts).toEqual(["2"]); // November had no bookings: left out, not counted as zero
  expect(vs.numbers).toEqual(["150.00", "250.00"]);
  expect(vs.statement).toContain("below the mean of the previous 2 month(s) with spending");
});

test("spending below the baseline", () => {
  const a = computeAggregates(
    [
      { month: "2025-03", category: "food.groceries", amount: -50000 },
      { month: "2025-04", category: "food.groceries", amount: -30000 },
    ],
    "2025-04",
  );
  const vs = a.facts.find((f) => f.id === "spend.vs-baseline")!;
  expect(vs.statement).toBe("Spending was CHF 200.00 (40%) below the mean of the previous 1 month(s) with spending, CHF 500.00.");
  expect(a.facts.find((f) => f.id === "category.change.food")!.statement).toContain("40% below");
});

test("income.balance overspent branch", () => {
  const a = computeAggregates(
    [
      { month: "2025-04", category: "income.salary", amount: 300000 },
      { month: "2025-04", category: "housing.rent", amount: -350000 },
    ],
    "2025-04",
  );
  const f = a.facts.find((x) => x.id === "income.balance")!;
  expect(f.statement).toBe("Income was CHF 3000.00; overspent CHF 500.00.");
  expect(f.numbers).toEqual(["3000.00", "500.00"]);
});

test("category mover threshold is CHF 50", () => {
  const at = (delta: number) =>
    computeAggregates(
      [
        { month: "2025-03", category: "food.groceries", amount: -20000 },
        { month: "2025-04", category: "food.groceries", amount: -(20000 + delta) },
      ],
      "2025-04",
    ).facts.some((f) => f.id === "category.change.food");
  expect(at(4999)).toBe(false);
  expect(at(5000)).toBe(true);
});

test("a refund-only baseline month counts as a month and lowers the mean", () => {
  const a = computeAggregates(
    [
      { month: "2025-03", category: "food.groceries", amount: 5000 }, // net refund
      { month: "2025-02", category: "food.groceries", amount: -45000 },
      { month: "2025-04", category: "food.groceries", amount: -30000 },
    ],
    "2025-04",
  );
  const vs = a.facts.find((f) => f.id === "spend.vs-baseline")!;
  expect(vs.counts).toEqual(["2"]);
  expect(vs.numbers).toEqual(["100.00", "200.00"]); // (-50 + 450) / 2 = 200 mean; 300 spent is 100 above
});

test("unknown categories are skipped, not counted as expenses", () => {
  const a = computeAggregates(
    [
      { month: "2025-04", category: "made.up", amount: -99900 },
      { month: "2025-04", category: "food.groceries", amount: -10000 },
    ],
    "2025-04",
  );
  expect(a.facts.find((f) => f.id === "spend.total")!.numbers).toEqual(["100.00"]);
});

test("the evidence gate stays linear on adversarial text and keeps its unit rules", () => {
  const spend = computeAggregates(rows, "2025-04").facts.filter((f) => f.id === "spend.total");
  // Long runs of spaces, digits and unit-like fragments used to cost quadratic time.
  const inputs = [
    "1" + " ".repeat(1900),
    ("12 " + " ".repeat(20)).repeat(80),
    "CHF" + " ".repeat(1900) + "1",
    ("1 months ").repeat(200),
  ];
  for (const text of inputs) {
    const t0 = performance.now();
    citesOnlyEvidence(text, spend, []);
    expect(performance.now() - t0).toBeLessThan(100);
  }
  // Longer than the cap is refused without scanning.
  expect(citesOnlyEvidence("Spending was CHF 2100.00. " + "x".repeat(2100), spend, [])).toBe(false);
  // Normal unit forms still work.
  expect(citesOnlyEvidence("Spending was CHF 2100.00.", spend, [])).toBe(true);
  expect(citesOnlyEvidence("Spending was 2100.00 CHF.", spend, [])).toBe(true);
  expect(citesOnlyEvidence("Spending was CHF   2100.00.", spend, [])).toBe(true);
  expect(citesOnlyEvidence("Spending was CHF 2099.00.", spend, [])).toBe(false);
});

test("integer rounding is half up and never divides floats", () => {
  expect(divRound(5, 2)).toBe(3);
  expect(divRound(4, 2)).toBe(2);
  expect(divRound(-5, 2)).toBe(-2); // ties go toward +infinity
  expect(divRound(7, 3)).toBe(2);
  expect(divRound(1, 3)).toBe(0);
  expect(percent(1, 6)).toBe(17); // 16.67
  expect(percent(1, 8)).toBe(13); // 12.5 rounds up
  expect(percent(5, 0)).toBe(0); // zero baseline: no division
  expect(percent(5, -3)).toBe(0);
});

test("a baseline mean is rounded in integer Rappen", () => {
  const a = computeAggregates(
    [
      { month: "2025-03", category: "food.groceries", amount: -10001 },
      { month: "2025-02", category: "food.groceries", amount: -10000 },
      { month: "2025-04", category: "food.groceries", amount: -20000 },
    ],
    "2025-04",
  );
  // mean of 10001 and 10000 is 10000.5, rounded half up to 10001
  expect(a.facts.find((f) => f.id === "spend.vs-baseline")!.numbers).toEqual(["99.99", "100.01"]);
});

test("a zero baseline or a month with only income gives no comparison", () => {
  const a = computeAggregates(
    [
      { month: "2025-03", category: "food.groceries", amount: 0 },
      { month: "2025-04", category: "food.groceries", amount: -5000 },
    ],
    "2025-04",
  );
  expect(a.facts.map((f) => f.id)).toEqual(["spend.total", "category.top.1"]);
  expect(computeAggregates([{ month: "2025-04", category: "income.salary", amount: 100000 }], "2025-04").facts).toEqual([]);
});

test("a category that nets to a refund is never reported with a negative amount", () => {
  const a = computeAggregates(
    [
      { month: "2025-03", category: "food.groceries", amount: -50000 },
      { month: "2025-04", category: "food.groceries", amount: 20000 },
      { month: "2025-04", category: "housing.rent", amount: -100000 },
    ],
    "2025-04",
  );
  for (const f of a.facts) for (const n of f.numbers) expect(n.startsWith("-")).toBe(false);
  expect(a.facts.some((f) => f.id === "category.change.food")).toBe(false);
});

test("digits glued to a prefix or a dot cannot hide from the gate", () => {
  const spend = computeAggregates([{ month: "2025-04", category: "food.groceries", amount: -10000 }], "2025-04");
  const facts = spend.facts.filter((f) => f.id === "spend.total"); // 100.00
  const ok = (t: string, months: string[] = []) => citesOnlyEvidence(t, facts, months);
  for (const t of ["Spending was CHF999999.", "Spending was CHF1500000.", "CHF 100.00 and CHF.5", "CHF 100.00 abc123", "CHF 100.00 xyz9", "CHF 100.00 in Q4", "CHF 100.00 v2"]) {
    expect(ok(t)).toBe(false);
  }
  // Still accepted: the fact in its usual forms, and the aggregate's own month as a date.
  expect(ok("Spending was CHF 100.00.")).toBe(true);
  expect(ok("Spending was CHF 100.")).toBe(true);
  expect(ok("Spending was 100.00 CHF.")).toBe(true);
  expect(ok("Spending in 2025-04 was CHF 100.00.", ["2025-04"])).toBe(true);
  expect(ok("Spending in 2025-04 was CHF 100.00.")).toBe(false); // month not declared
  expect(ok("In 2025-04x, CHF 100.00.", ["2025-04"])).toBe(false);
  expect(ok("Spending was CHF 100.00, second highest.")).toBe(true); // ordinal words carry no digits
});

test("a baseline month netted to zero by reimbursements still counts as a month", () => {
  const a = computeAggregates(
    [
      { month: "2025-03", category: "food.groceries", amount: 0 },
      { month: "2025-02", category: "food.groceries", amount: -40000 },
      { month: "2025-04", category: "food.groceries", amount: -30000 },
    ],
    "2025-04",
  );
  const vs = a.facts.find((f) => f.id === "spend.vs-baseline")!;
  expect(vs.counts).toEqual(["2"]);
  expect(vs.numbers).toEqual(["100.00", "200.00"]); // mean (0 + 400) / 2 = 200; 300 spent is 100 above
});

test("number formats and symbols outside the evidence's own form are refused", () => {
  const spend = computeAggregates(rows, "2025-04").facts.filter((f) => f.id === "spend.total"); // 2100.00
  const ok = (t: string) => citesOnlyEvidence(t, spend, []);
  expect(ok("Spending was CHF 2'100.00.")).toBe(true);
  expect(ok("Spending was CHF 2100.")).toBe(true);
  expect(ok("Spending was CHF 2 100.00.")).toBe(false); // split digit groups
  expect(ok("Spending was CHF 2 100,00.")).toBe(false); // comma decimal
  expect(ok("Spending was CHF 2,100.00.")).toBe(false);
  expect(ok("Spending was 2100.00 francs.")).toBe(true);
  expect(ok("Spending was CHF 2100k.")).toBe(false); // glued multiplier
  expect(ok("Spending was CHF 2100.00k.")).toBe(false);
  expect(ok("Spending was CHF ٢١٠٠.")).toBe(false); // Arabic-Indic digits
  expect(ok("Spending was CHF ２１００.")).toBe(false); // fullwidth digits
  expect(ok("Spending was CHF 2100 and about ½ of it.")).toBe(false);
  expect(ok("Spending was CHF 2100 in 2025.")).toBe(false); // a year is a number, not a date token
  expect(ok("Spending was CHF 2100 on the 3rd.")).toBe(false); // ordinal
  expect(ok("Spending was CHF 2100, 20-30% more.")).toBe(false); // range
  expect(ok("Spending was CHF 2100 (12.5%).")).toBe(false);
  expect(ok("Spending was 2100.")).toBe(false); // a bare integer has no unit
});

test("a share of spending is never above 100%, however much came back in another category", () => {
  // Food 100.00, and 60.00 more tax refund than tax paid: 40.00 spent in all.
  const agg = computeAggregates([{ month: "2026-03", category: "food.groceries", amount: -10000 }, { month: "2026-03", category: "finance.taxes", amount: 6000 }], "2026-03");
  expect(agg.facts.find((f) => f.id === "category.top.1")!.statement).toBe("Food was CHF 100.00, 100% of spending.");
});
