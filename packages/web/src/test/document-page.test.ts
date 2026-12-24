import { expect, test } from "bun:test";
import { countingNote, fieldItems } from "../lib/document-page";

const box = { page: 1, x0: 0, y0: 0, x1: 1, y1: 1 };

test("fields: empty ones are left out, the tax year is not money, boxes follow their field", () => {
  const items = fieldItems({ taxYear: 2025, gross: 100_00, other: 0, canton: "BE", expenses: "" }, [{ label: "gross", box }]);
  expect(items.map((i) => i.id)).toEqual(["taxYear", "gross", "canton"]);
  expect(items[0]).toMatchObject({ value: "", sub: "2025" });
  expect(items[1]!.boxes).toEqual([box]);
});

test("the note never calls a receipt or evidence a booking", () => {
  expect(countingNote({ kind: "receipt", archived: false, evidence: false, booked: 0 })).toContain("never a new booking");
  expect(countingNote({ kind: "lohnausweis", archived: false, evidence: true, booked: 0 })).toContain("Evidence only");
});
