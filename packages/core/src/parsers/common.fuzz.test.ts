import { expect, test } from "bun:test";
import * as fc from "fast-check";
import type { Word } from "../pdf";
import { amounts, decimal, joinThousands, rappen } from "./common";

// Fixed seed for deterministic CI. A failure prints "seed" and "path"; replay by passing both
// in `cfg` below ({ seed, path, numRuns }). See CONTRIBUTING.md, "Fuzzing".
const cfg = { seed: 20260103, numRuns: 400 };

const francs = (n: number, sep: string) => {
  const abs = Math.abs(n);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  return `${n < 0 ? "-" : ""}${whole}.${String(abs % 100).padStart(2, "0")}`;
};

test("rappen: francs with two decimals parse back to the same integer", () => {
  fc.assert(
    fc.property(fc.integer({ min: -9_000_000_000_000, max: 9_000_000_000_000 }), fc.constantFrom("", "'", "’", " "), (n, sep) => {
      const v = rappen(francs(n, sep));
      expect(v).toBe(n);
    }),
    cfg,
  );
});

test("rappen and decimal: arbitrary strings give a safe integer / finite number or undefined", () => {
  const s = fc.oneof(fc.string({ maxLength: 30 }), fc.stringMatching(/^[-+0-9.,' ’eE]{0,30}$/));
  fc.assert(
    fc.property(s, (x) => {
      const r = rappen(x);
      if (r !== undefined) expect(Number.isSafeInteger(r)).toBe(true);
      const d = decimal(x);
      if (d !== undefined) expect(Number.isFinite(d)).toBe(true);
    }),
    cfg,
  );
});

test("rappen: more than two decimals, exponents and non-numbers are rejected", () => {
  for (const s of ["1.234", "1e3", "NaN", "Infinity", "1.5", ".50", "1.", "--1.00", "1.00-"]) expect(rappen(s)).toBeUndefined();
});

test("decimal: formatted decimals round-trip without drift", () => {
  fc.assert(
    fc.property(fc.nat(1_000_000), fc.integer({ min: 0, max: 999 }), (a, b) => {
      const s = `${a}.${String(b).padStart(3, "0")}`;
      expect(decimal(s)).toBe(Number(s));
      expect(decimal(s.replace(".", ","))).toBe(Number(s));
    }),
    cfg,
  );
});

const word = (text: string, x0: number, w = 10): Word => ({ page: 1, text, x0, x1: x0 + w, y0: 0, y1: 10 });
const lineArb = fc
  .array(fc.tuple(fc.stringMatching(/^-?[0-9.']{0,8}$/), fc.integer({ min: 0, max: 20 }), fc.integer({ min: 1, max: 30 })), { maxLength: 30 })
  .map((ws) => {
    let x = 0;
    return ws.map(([t, gap, w]) => {
      const out = word(t, x + gap, w);
      x = out.x1;
      return out;
    });
  });

test("joinThousands and amounts: arbitrary lines give safe integer amounts and keep the right edge", () => {
  fc.assert(
    fc.property(lineArb, (line) => {
      const joined = joinThousands(line);
      expect(joined.length).toBeLessThanOrEqual(line.length);
      if (line.length) expect(joined.at(-1)!.x1).toBe(line.at(-1)!.x1);
      for (const a of amounts(line)) expect(Number.isSafeInteger(a.r)).toBe(true);
    }),
    cfg,
  );
});

test("joinThousands: a thousands-spaced amount is read as one amount", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1000, max: 999_999_999 }), (n) => {
      const parts = francs(n * 100 + 13, " ").split(" ");
      let x = 0;
      const line = parts.map((p) => {
        const w = word(p, x, 20);
        x += 24;
        return w;
      });
      expect(amounts(line).map((a) => a.r)).toEqual([n * 100 + 13]);
    }),
    cfg,
  );
});

test("joinThousands: long runs finish quickly", () => {
  const line = Array.from({ length: 20_000 }, (_, i) => word("123", i * 12, 10));
  const t0 = performance.now();
  joinThousands(line);
  amounts(line);
  expect(performance.now() - t0).toBeLessThan(2000);
});
