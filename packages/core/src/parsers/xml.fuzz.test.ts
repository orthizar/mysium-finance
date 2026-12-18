import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { parseCamt053, xmlRappen } from "./camt053";
import { decodeXml, parseXml } from "./xml";

// Property tests with a fixed seed, so CI is deterministic. A failure prints "seed" and
// "path"; replay it by passing both in `cfg` below ({ seed, path, numRuns }) and the shrunk
// counterexample reappears first. See CONTRIBUTING.md, "Fuzzing".
const cfg = { seed: 20260101, numRuns: 300 };

/** Anything thrown must be an Error with a message; returns the result, or undefined on a throw. */
function safely<T>(f: () => T): T | undefined {
  try {
    return f();
  } catch (e) {
    expect(e).toBeInstanceOf(Error);
    expect((e as Error).message.length).toBeGreaterThan(0);
    return undefined;
  }
}

const xmlish = fc.stringMatching(/^[<>/&;#x"'=! ?\-[\]a-zA-Z0-9:\n]{0,200}$/);

test("parseXml: arbitrary strings throw only Errors", () => {
  fc.assert(fc.property(fc.oneof(fc.string({ maxLength: 300 }), xmlish), (s) => void safely(() => parseXml(s))), cfg);
});

test("parseXml: tag soup built from real tokens throws only Errors", () => {
  const tok = fc.constantFrom("<a>", "</a>", "<b x='1'>", "</b>", "<c/>", "&amp;", "&#x41;", "&#0;", "&bogus;", "<![CDATA[", "]]>", "<!--", "-->", "<?", "?>", "text", '"', "=", "<a x=", "\u0000");
  fc.assert(fc.property(fc.array(tok, { maxLength: 40 }), (t) => void safely(() => parseXml(t.join("")))), cfg);
});

test("parseXml: well-formed trees parse back to their shape", () => {
  type T = { n: string; kids: T[] };
  const name = fc.stringMatching(/^[a-z][a-z0-9]{0,6}$/);
  const tree = fc.letrec<{ t: T }>((tie) => ({ t: fc.record({ n: name, kids: fc.array(tie("t"), { maxLength: 3 }) }) })).t;
  const ser = (t: T): string => `<${t.n}>${t.kids.map(ser).join("")}</${t.n}>`;
  const count = (t: T): number => 1 + t.kids.reduce((a, k) => a + count(k), 0);
  const nodes = (n: ReturnType<typeof parseXml>): number => 1 + n.children.reduce((a, k) => a + nodes(k), 0);
  fc.assert(fc.property(tree, (t) => nodes(parseXml(ser(t))) === count(t)), cfg);
});

test("parseXml: adversarial shapes finish quickly and throw only Errors", () => {
  const shapes: string[] = [
    "<a>".repeat(20_000) + "</a>".repeat(20_000),
    "<a>".repeat(20_000),
    "<a " + Array.from({ length: 20_000 }, (_, i) => `k${i}="v"`).join(" ") + "/>",
    "<a>" + "&amp;".repeat(100_000) + "</a>",
    "<a>" + "&#x41;".repeat(100_000) + "</a>",
    "<a>" + "&".repeat(100_000) + "</a>",
    "<a>" + "<!--".repeat(20_000) + "</a>",
    "<a x='" + "<".repeat(100_000),
    "<".repeat(100_000),
    "<a>" + "<![CDATA[".repeat(20_000),
  ];
  const t0 = performance.now();
  for (const s of shapes) safely(() => parseXml(s));
  expect(performance.now() - t0).toBeLessThan(3000);
});

test("decodeXml: arbitrary bytes throw only Errors; lenient mode never throws", () => {
  fc.assert(
    fc.property(fc.uint8Array({ maxLength: 400 }), (b) => {
      safely(() => decodeXml(b));
      expect(typeof decodeXml(b, false)).toBe("string");
    }),
    cfg,
  );
});

test("decodeXml: declared encodings and BOMs never crash", () => {
  const head = fc.constantFrom('<?xml version="1.0" encoding="UTF-8"?>', '<?xml encoding="utf-16"?>', '<?xml encoding="nope"?>', '<?xml encoding="', "﻿", "<\u0000");
  fc.assert(
    fc.property(head, fc.uint8Array({ maxLength: 100 }), (h, b) => {
      safely(() => decodeXml(new Uint8Array([...new TextEncoder().encode(h), ...b])));
    }),
    cfg,
  );
});

test("xmlRappen: integer Rappen round-trip exactly", () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }), (n) => {
      const whole = String(Math.floor(n / 100));
      expect(xmlRappen(`${whole}.${String(n % 100).padStart(2, "0")}`)).toBe(n);
    }),
    cfg,
  );
});

test("xmlRappen: arbitrary strings give a safe non-negative integer or undefined", () => {
  fc.assert(
    fc.property(fc.oneof(fc.string({ maxLength: 40 }), fc.stringMatching(/^[-+0-9.,' eE]{0,30}$/)), (s) => {
      const v = xmlRappen(s);
      if (v !== undefined) {
        expect(Number.isSafeInteger(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
      }
    }),
    cfg,
  );
});

test("xmlRappen: rejects signs, separators, a third non-zero decimal and non-numbers", () => {
  for (const s of ["-1.00", "+1.00", "1'000.00", "1,00", "1.005", "1.", ".5", "1e3", "NaN", "Infinity", "", "99999999999999999.00", "0x10"]) expect(xmlRappen(s)).toBeUndefined();
  fc.assert(fc.property(fc.nat(99999), fc.integer({ min: 1, max: 9 }), (n, d) => xmlRappen(`${n}.00${d}`) === undefined), cfg);
});

test("parseCamt053: arbitrary text throws only Errors", () => {
  fc.assert(fc.property(fc.oneof(fc.string({ maxLength: 300 }), xmlish), (s) => void safely(() => parseCamt053(s))), cfg);
});
