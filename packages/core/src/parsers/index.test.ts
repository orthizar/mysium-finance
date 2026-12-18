import { expect, test } from "bun:test";
import type { PdfText } from "../pdf";
import { parse } from "./index";

const pdf: PdfText = { pages: [{ width: 595, height: 842 }], words: [{ page: 1, text: "Pizzeria", x0: 60, y0: 90, x1: 110, y1: 100 }] };

test("parse returns undefined for a kind that has no parser", () => {
  // Ingest stores photos as kind 'receipt'; an OCR'd photo with words used to call parsers['receipt'].
  expect(parse("receipt", pdf)).toBeUndefined();
  expect(parse("unknown", pdf)).toBeUndefined();
  // Not an own property of the parser table, so it must not dispatch through the prototype.
  expect(parse("toString", pdf)).toBeUndefined();
});
