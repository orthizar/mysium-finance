import { expect, test } from "bun:test";
import { decodeXml, parseXml, val } from "./xml";

test("parses elements, attributes, entities, CDATA and comments", () => {
  const r = parseXml(`<?xml version="1.0"?><!-- c --><a:Doc xmlns:a="u"><B x="1" y='a&amp;b'>t &lt; u<![CDATA[<raw>]]></B><C/></a:Doc>`);
  expect(r.name).toBe("Doc");
  expect(r.children.map((c) => c.name)).toEqual(["B", "C"]);
  expect(r.children[0]!.attrs).toEqual({ x: "1", y: "a&b" });
  expect(val(r, "B")).toBe("t < u<raw>");
});

test("a '>' inside a quoted attribute does not end the tag", () => {
  expect(parseXml(`<a t="x>y"><b/></a>`).attrs.t).toBe("x>y");
});

test("rejects malformed input", () => {
  for (const bad of ["<a>", "<a></b>", "<a><!-- open</a>", "<a b=1/>", "<a b='x/>", "<!DOCTYPE a><a/>", ""]) expect(() => parseXml(bad)).toThrow();
});

test("pathological input is linear, not quadratic", () => {
  for (const unit of ["<!--", "<![CDATA[a", "<?x", "<a b='", "<a ", "</", "&#x"]) {
    const src = `<r>${unit.repeat(20000)}`;
    const t0 = performance.now();
    try {
      parseXml(src);
    } catch {}
    expect(performance.now() - t0).toBeLessThan(100);
  }
});

test("decodes UTF-8 with and without BOM", () => {
  const s = `<?xml version="1.0" encoding="UTF-8"?><a>Zürich</a>`;
  expect(decodeXml(new TextEncoder().encode(s))).toBe(s);
  expect(decodeXml(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(s)]))).toBe(s);
});

const utf16 = (s: string, le: boolean, bom: boolean) => {
  const out = new Uint8Array((bom ? 2 : 0) + s.length * 2);
  if (bom) out.set(le ? [0xff, 0xfe] : [0xfe, 0xff]);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out.set(le ? [c & 0xff, c >> 8] : [c >> 8, c & 0xff], (bom ? 2 : 0) + i * 2);
  }
  return out;
};

test("decodes UTF-16 in either byte order, with or without BOM", () => {
  const s = `<?xml version="1.0" encoding="UTF-16"?><a>Zürich</a>`;
  for (const le of [true, false]) for (const bom of [true, false]) expect(decodeXml(utf16(s, le, bom))).toBe(s);
});

test("honours a declared ISO-8859-1 encoding", () => {
  const s = `<?xml version="1.0" encoding="ISO-8859-1"?><a>Zürich</a>`;
  const bytes = Uint8Array.from(s, (ch) => ch.charCodeAt(0));
  expect(decodeXml(bytes)).toBe(s);
  // The same bytes read as UTF-8 are malformed.
  expect(() => decodeXml(Uint8Array.from(`<a>Zürich</a>`, (ch) => ch.charCodeAt(0)))).toThrow();
});

test("rejects an unknown encoding", () => {
  expect(() => decodeXml(new TextEncoder().encode(`<?xml version="1.0" encoding="x-nonsense"?><a/>`))).toThrow(/encoding/);
});

test("character references: tab, newline, BMP and astral characters decode; the rest throw", () => {
  expect(parseXml("<a>&#9;&#xA;&#x20AC;&#x1F600;</a>").text).toBe("\t\n\u20ac\u{1F600}");
  expect(parseXml(`<a t="&#65;"/>`).attrs.t).toBe("A");
  for (const bad of ["&#x110000;", "&#xFFFFFF;", "&#0;", "&#x1F;", "&#xD800;", "&#xFFFE;"]) {
    expect(() => parseXml(`<a>${bad}</a>`)).toThrow(/character reference/);
    expect(() => parseXml(`<a t="${bad}"/>`)).toThrow(/character reference/);
  }
});
