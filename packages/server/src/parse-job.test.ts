import { expect, test } from "bun:test";
import { mayBook } from "./parse-job";

// The SQL behaviour of the parse job is pinned on a real database in parse-job.int.test.ts.

test("only a reconciled statement with an account may create bookings", () => {
  expect(mayBook({ reconciled: true, account: "CH00" })).toBe(true);
});

test("a document that does not reconcile creates nothing", () => {
  expect(mayBook({ reconciled: false, account: "CH00" })).toBe(false);
});

test("a booking confirmation and a document without an account create nothing", () => {
  expect(mayBook({ reconciled: true, account: "CH00", proof: true })).toBe(false);
  expect(mayBook({ reconciled: true })).toBe(false);
  expect(mayBook({ reconciled: true, account: "" })).toBe(false);
});
