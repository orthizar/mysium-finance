import { expect, test } from "bun:test";
import { validIban } from "./iban";

test("example IBANs pass; one changed digit or a wrong length does not", () => {
  expect(validIban("CH93 0076 2011 6238 5295 7")).toBe(true);
  expect(validIban("DE89370400440532013000")).toBe(true);
  expect(validIban("CH9300762011623852958")).toBe(false);
  expect(validIban("CH930076201162385295")).toBe(false);
  expect(validIban("CH00 OCR")).toBe(false);
  expect(validIban("")).toBe(false);
});
