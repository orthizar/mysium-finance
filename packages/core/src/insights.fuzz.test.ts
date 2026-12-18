import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { citedNumbers, citesOnlyEvidence, type Fact } from "./insights";

// Fixed seed for deterministic CI. A failure prints "seed" and "path"; replay by passing both
// in `cfg` below ({ seed, path, numRuns }). See CONTRIBUTING.md, "Fuzzing".
const cfg = { seed: 20260105, numRuns: 500 };

const fact = (numbers: string[], percents: string[] = [], counts: string[] = []): Fact => ({ id: "f", statement: "Spending was CHF 120.50.", numbers, percents, counts });
const chfArb = fc.tuple(fc.nat(99999), fc.nat(99)).map(([a, b]) => `${a}.${String(b).padStart(2, "0")}`);
const factsArb = fc
  .tuple(fc.array(chfArb, { maxLength: 4 }), fc.array(fc.nat(500).map(String), { maxLength: 3 }), fc.array(fc.integer({ min: 1, max: 24 }).map(String), { maxLength: 3 }))
  .map(([n, p, c]) => [fact(n, p, c)]);

const textArb = fc.oneof(
  fc.string({ maxLength: 120 }),
  fc.array(fc.constantFrom("CHF", " ", "120.50", "5", "%", "months", "3", "'", "1'000", "-", "−", "Q4", "k", "x", "0.5", "kept", "more", "doubled", "٣", "１"), { maxLength: 14 }).map((t) => t.join("")),
);

test("citesOnlyEvidence: accepted text cites only numbers the facts carry", () => {
  fc.assert(
    fc.property(textArb, factsArb, (text, facts) => {
      if (!citesOnlyEvidence(text, facts)) return;
      const f = facts[0]!;
      const allowed = new Set([...f.numbers, ...f.numbers.map((n) => n.replace(/\.00$/, "")), ...f.percents, ...f.counts]);
      for (const n of citedNumbers(text)) expect(allowed.has(n)).toBe(true);
    }),
    cfg,
  );
});

test("citesOnlyEvidence: a CHF amount outside the facts is always refused", () => {
  fc.assert(
    fc.property(chfArb, chfArb, (cited, known) => {
      fc.pre(cited !== known && cited.replace(/\.00$/, "") !== known);
      expect(citesOnlyEvidence(`You spent CHF ${cited}.`, [fact([known])])).toBe(false);
      expect(citesOnlyEvidence(`You spent CHF ${known}.`, [fact([known])])).toBe(true);
    }),
    cfg,
  );
});

test("citesOnlyEvidence: an extra digit is refused wherever it hides", () => {
  const hide = fc.constantFrom("Q4", "CHF999999", "CHF.5", "120k", "3x", "٣", "１", "½", "-5", "−5", "2024-13");
  fc.assert(
    fc.property(hide, (h) => {
      expect(citesOnlyEvidence(`Spent CHF 120.50 and ${h}.`, [fact(["120.50"])])).toBe(false);
    }),
    cfg,
  );
});

test("citesOnlyEvidence: no evidence accepts nothing; arbitrary input never throws", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 100 }), fc.array(fc.string({ maxLength: 10 }), { maxLength: 3 }), (t, months) => {
      expect(citesOnlyEvidence(t, [])).toBe(false);
      expect(typeof citesOnlyEvidence(t, [fact(["1.00"], ["5"], ["2"])], months)).toBe("boolean");
    }),
    cfg,
  );
});

test("citesOnlyEvidence: long adversarial text finishes quickly", () => {
  const facts = [fact(["120.50"], ["5"], ["3"])];
  const shapes = ["1".repeat(20_000), "CHF ".repeat(5_000), " ".repeat(20_000) + "1", "1'".repeat(10_000), "1.".repeat(10_000), "- ".repeat(10_000) + "1", "1 ".repeat(1_000) + "%".repeat(1_000)];
  const t0 = performance.now();
  for (const s of shapes) citesOnlyEvidence(s, facts);
  expect(performance.now() - t0).toBeLessThan(2000);
});
