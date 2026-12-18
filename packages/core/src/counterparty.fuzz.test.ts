import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { counterparty } from "./counterparty";

// Fixed seed for deterministic CI. A failure prints "seed" and "path"; replay by passing both
// in `cfg` below ({ seed, path, numRuns }). See CONTRIBUTING.md, "Fuzzing".
const cfg = { seed: 20260104, numRuns: 300 };

test("counterparty: arbitrary text and details give a trimmed, single-spaced string", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 80 }), fc.array(fc.string({ maxLength: 80 }), { maxLength: 6 }), (t, d) => {
      const c = counterparty(t, d);
      expect(c).toBe(c.trim());
      expect(/\s{2,}/.test(c)).toBe(false);
    }),
    cfg,
  );
});

test("counterparty: repeated shapes finish in linear time", () => {
  const shapes = ["A ".repeat(10_000), " ".repeat(20_000), "(CH)".repeat(5_000), "APPLE PAY ".repeat(2_000), "1 ".repeat(10_000), "CH".repeat(10_000) + " (CH)", "A".repeat(20_000) + " ".repeat(20_000)];
  const t0 = performance.now();
  for (const s of shapes) counterparty(s, [s, s]);
  expect(performance.now() - t0).toBeLessThan(2000);
});
