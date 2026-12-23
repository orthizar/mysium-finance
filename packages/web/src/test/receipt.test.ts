import { expect, test } from "bun:test";
import { toRappen, toText } from "../lib/receipt";

test("typed amounts become integer Rappen", () => {
  expect([toRappen("12"), toRappen("12.5"), toRappen("-0.30"), toRappen("12,05"), toRappen("1'234.50"), toRappen("0.29")]).toEqual([1200, 1250, -30, 1205, 123450, 29]);
  expect([toRappen(""), toRappen("1.234"), toRappen("abc"), toRappen("1.2.3")]).toEqual([null, null, null, null]);
  expect([toText(5), toText(-30), toText(123450)]).toEqual(["0.05", "-0.30", "1234.50"]);
});
