import { expect, test } from "bun:test";
import * as fc from "fast-check";
import example from "../../mappings/example-bank.csv.json";
import { cleanMapping, csvRappen, decodeCsv, parseCsv, parseCsvRows, validateMapping, type CsvMapping } from "./csv";

// Fixed seed for deterministic CI. A failure prints "seed" and "path"; replay by passing both
// in `cfg` below ({ seed, path, numRuns }). See CONTRIBUTING.md, "Fuzzing".
const cfg = { seed: 20260102, numRuns: 300 };
const mapping = example as CsvMapping;
const csvish = fc.stringMatching(/^[a-zA-Z0-9 ;,"'.\-\r\n\t]{0,300}$/);

test("parseCsvRows: arbitrary text and delimiters throw only Errors", () => {
  fc.assert(
    fc.property(fc.oneof(fc.string({ maxLength: 300 }), csvish), fc.constantFrom(",", ";", "\t", "|", '"', "a"), (s, d) => {
      try {
        expect(Array.isArray(parseCsvRows(s, d))).toBe(true);
      } catch (e) {
        expect(e).toBeInstanceOf(Error);
      }
    }),
    cfg,
  );
});

test("parseCsvRows: quoted records round-trip quotes, delimiters and newlines", () => {
  const field = fc.string({ maxLength: 20 }).filter((s) => s.trim() !== "" && !s.includes("﻿"));
  fc.assert(
    fc.property(fc.array(fc.array(field, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 5 }), (rows) => {
      const q = (f: string) => `"${f.replace(/"/g, '""')}"`;
      expect(parseCsvRows(rows.map((r) => r.map(q).join(";")).join("\n"), ";")).toEqual(rows);
    }),
    cfg,
  );
});

test("parseCsvRows: adversarial inputs finish quickly", () => {
  const t0 = performance.now();
  for (const s of ['"'.repeat(100_000), '"a'.repeat(50_000), ",".repeat(200_000), "\n".repeat(200_000), '""'.repeat(100_000) + '"', '"\r'.repeat(50_000)]) {
    try {
      parseCsvRows(s);
    } catch (e) {
      expect(e).toBeInstanceOf(Error);
    }
  }
  expect(performance.now() - t0).toBeLessThan(3000);
});

test("decodeCsv: arbitrary bytes always decode to a string", () => {
  fc.assert(fc.property(fc.uint8Array({ maxLength: 300 }), (b) => typeof decodeCsv(b) === "string"), cfg);
});

test("csvRappen: formatted integers round-trip in every number format", () => {
  const fmts: CsvMapping["number"][] = [{ decimal: ".", thousands: "'" }, { decimal: ".", thousands: "’" }, { decimal: ",", thousands: "." }, { decimal: ",", thousands: " " }, { decimal: ".", thousands: "," }, { decimal: "." }];
  fc.assert(
    fc.property(fc.integer({ min: -9_000_000_000_000, max: 9_000_000_000_000 }), fc.constantFrom(...fmts), (n, f) => {
      const abs = Math.abs(n);
      const whole = String(Math.floor(abs / 100));
      const grouped = f.thousands ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, f.thousands) : whole;
      expect(csvRappen(`${n < 0 ? "-" : ""}${grouped}${f.decimal}${String(abs % 100).padStart(2, "0")}`, f)).toBe(n);
    }),
    cfg,
  );
});

test("csvRappen: arbitrary strings give a safe integer or undefined", () => {
  const fmt = fc.constantFrom<CsvMapping["number"]>({ decimal: ".", thousands: "'" }, { decimal: ",", thousands: "." }, { decimal: "." }, { decimal: ".", thousands: "" });
  fc.assert(
    fc.property(fc.oneof(fc.string({ maxLength: 30 }), fc.stringMatching(/^[-+0-9.,' ’ ]{0,30}$/)), fmt, (s, f) => {
      const v = csvRappen(s, f);
      if (v !== undefined) expect(Number.isSafeInteger(v)).toBe(true);
    }),
    cfg,
  );
});

test("csvRappen: misplaced thousands separators are rejected", () => {
  for (const s of ["1'23.50", "12'34'56.00", "'123.00", "1''234.00", "1'2345.00"]) expect(csvRappen(s, { decimal: ".", thousands: "'" })).toBeUndefined();
});

const key = fc.constantFrom("name", "account", "columns", "date", "balance", "text", "sign", "dateFormat", "order", "number", "decimal", "openingBalance", "closingBalance", "line", "column", "delimiter", "skipLines");
const anyJson = fc.letrec((tie) => ({
  v: fc.oneof({ maxDepth: 3 }, fc.constant(null), fc.boolean(), fc.double(), fc.string({ maxLength: 12 }), fc.array(tie("v"), { maxLength: 3 }), fc.dictionary(key, tie("v"), { maxKeys: 6 })),
})).v;

test("validateMapping: arbitrary JSON values give a message or undefined, never throw", () => {
  fc.assert(
    fc.property(anyJson, (m) => {
      const r = validateMapping(m);
      expect(r === undefined || typeof r === "string").toBe(true);
    }),
    cfg,
  );
});

test("validateMapping and cleanMapping: mutated example mappings", () => {
  const mutate = fc.record({ key: fc.constantFrom("name", "account", "delimiter", "skipLines", "footerLines", "dateFormat", "order", "sign", "header", "currency", "number", "columns", "openingBalance"), value: anyJson });
  fc.assert(
    fc.property(mutate, ({ key, value }) => {
      const m = { ...structuredClone(mapping), [key]: value };
      if (validateMapping(m) === undefined) expect(validateMapping(cleanMapping(m as CsvMapping))).toBeUndefined();
    }),
    cfg,
  );
});

test("parseCsv: arbitrary text never throws and reconciled means every check passed", () => {
  const rowish = fc.array(fc.stringMatching(/^[a-zA-Z0-9 ;"'.\-]{0,40}$/), { maxLength: 8 }).map((r) => r.join("\n"));
  fc.assert(
    fc.property(fc.oneof(fc.string({ maxLength: 300 }), csvish, rowish), (s) => {
      const st = parseCsv(s, mapping);
      expect(st.reconciled).toBe(st.checks.every((c) => c.ok));
      expect(st.checks.length).toBeGreaterThan(0);
      if (st.reconciled) for (const t of st.txns) expect(Number.isSafeInteger(t.amount)).toBe(true);
    }),
    cfg,
  );
});

test("parseCsv: a wrong debit never reconciles against the printed balance", () => {
  const file = (a: string) => ["Opening balance;1'000.00;CH00 0000 0000 0000 0000 0", "Booking date;Value date;Description;Details;Debit;Credit;Balance", `02.03.2025;02.03.2025;Pizzeria Roma;MUSTER ANNA;${a};;900.00`, "Closing balance;900.00"].join("\n");
  expect(parseCsv(file("100.00"), mapping).reconciled).toBe(true);
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 999999 }), (n) => {
      const a = `${Math.floor(n / 100)}.${String(n % 100).padStart(2, "0")}`;
      expect(parseCsv(file(a), mapping).reconciled).toBe(n === 10000);
    }),
    cfg,
  );
});
