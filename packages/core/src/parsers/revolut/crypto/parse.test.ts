import { expect, test } from "bun:test";
import type { PdfText, Word } from "../../../pdf";
import { parseCrypto } from ".";
import fixture from "./fixtures/statement.words.json";

const words = fixture.words as Word[];
const run = (ws: Word[]) => parseCrypto({ pages: fixture.pages, words: ws } as PdfText);

test("each holder's positions are their own depot", () => {
  const other = words.map((w) => (w.text === "MUSTER ANNA" ? { ...w, text: "BEISPIEL BEAT" } : w));
  expect([run(words).account, run(other).account]).toEqual(["Revolut Crypto MUSTER ANNA", "Revolut Crypto BEISPIEL BEAT"]);
});

test("a statement that names no holder does not reconcile", () => {
  expect(run(words.filter((w) => w.text !== "MUSTER ANNA")).reconciled).toBe(false);
});
