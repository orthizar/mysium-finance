import { expect, test } from "bun:test";
import { choices } from "../lib/review";

const past = [
  { amount: "-1", category_id: "a" },
  { amount: "-1", category_id: "b" },
  { amount: "-1", category_id: "b" },
  { amount: "1", category_id: "income" },
  { amount: "-1", category_id: "other.uncategorised" },
  { amount: "-1", category_id: "c" },
  { amount: "-1", category_id: "d" },
];
const allowed = new Set(["a", "b", "c", "d", "income", "other.uncategorised"]);

test("the suggestion leads, then the most used of the same direction, at most three", () => {
  expect(choices("-500", past, allowed, "d")).toEqual(["d", "b", "a"]);
  expect(choices("500", past, allowed)).toEqual(["income"]);
  expect(choices("-500", past, allowed, "nope")).toEqual(["b", "a", "c"]);
});
