import { expect, test } from "bun:test";
import { isCamt053 } from "./ingest";

const xml = `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"></Document>`;

test("sniff finds camt.053 behind a long leading comment", () => {
  const b = new TextEncoder().encode(`<?xml version="1.0"?><!-- ${"x".repeat(10000)} -->${xml}`);
  expect(isCamt053(b)).toBe(true);
});

test("sniff handles UTF-16 with a BOM", () => {
  const b = new Uint8Array(2 + xml.length * 2);
  b.set([0xff, 0xfe]);
  for (let i = 0; i < xml.length; i++) b[2 + i * 2] = xml.charCodeAt(i);
  expect(isCamt053(b)).toBe(true);
});

test("sniff rejects other XML", () => {
  expect(isCamt053(new TextEncoder().encode("<a/>"))).toBe(false);
});

test("sniff honours a declared ISO-8859-1 encoding and refuses an unknown one", () => {
  const latin = `<?xml version="1.0" encoding="ISO-8859-1"?><!-- Zürich --><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"/>`;
  expect(isCamt053(Uint8Array.from(latin, (c) => c.charCodeAt(0)))).toBe(true);
  expect(isCamt053(new TextEncoder().encode(latin.replace("ISO-8859-1", "x-nonsense")))).toBe(false);
});
