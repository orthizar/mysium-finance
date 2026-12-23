/** A minimal XML element tree: namespaces stripped, DTDs refused (no entity expansion tricks). */
export interface XmlNode {
  name: string;
  /** The namespace of the element's own prefix, when the element itself declares it (a root always does). */
  ns?: string;
  attrs: Record<string, string>;
  text: string;
  children: XmlNode[];
}

/** Largest XML file accepted, in bytes (and characters once decoded). Bank statements are far smaller. */
export const MAX_XML_BYTES = 20 * 1024 * 1024;

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** A numeric character reference, which must name a character XML 1.0 allows (not a control code, surrogate or out of range). */
function charRef(ref: string, cp: number): string {
  const ok = cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
  if (!ok) throw new Error(`Invalid XML character reference ${ref}`);
  return String.fromCodePoint(cp);
}

const unescape = (s: string) =>
  s.indexOf("&") < 0
    ? s
    : s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-z]{1,8});/g, (m, e: string) => {
        if (e.startsWith("#")) return charRef(m, e.startsWith("#x") ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
        return ENT[e] ?? m;
      });

const local = (s: string) => s.slice(s.lastIndexOf(":") + 1);
const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";

/**
 * Decode XML bytes: a BOM wins, then BOM-less UTF-16 (`<` next to a zero byte), then the
 * declaration's `encoding`, else UTF-8. `fatal` rejects malformed input instead of replacing
 * it; the ingest sniff decodes a truncated head and passes false.
 */
export function decodeXml(bytes: Uint8Array, fatal = true): string {
  const [a, b, c] = bytes;
  let enc = "utf-8";
  let skip = 0;
  if (a === 0xef && b === 0xbb && c === 0xbf) skip = 3;
  else if (a === 0xff && b === 0xfe) [enc, skip] = ["utf-16le", 2];
  else if (a === 0xfe && b === 0xff) [enc, skip] = ["utf-16be", 2];
  else if (a === 0x3c && b === 0x00) enc = "utf-16le";
  else if (a === 0x00 && b === 0x3c) enc = "utf-16be";
  else {
    // The declaration is ASCII in every ASCII-compatible encoding.
    const head = new TextDecoder("latin1").decode(bytes.subarray(0, 256));
    const end = head.indexOf("?>");
    const decl = head.startsWith("<?xml") && end > 0 ? head.slice(0, end) : "";
    const m = /\bencoding\s*=\s*["']([A-Za-z0-9._-]{1,40})["']/.exec(decl);
    if (m) enc = m[1]!.toLowerCase();
  }
  let dec: TextDecoder;
  try {
    dec = new TextDecoder(enc, { fatal, ignoreBOM: true });
  } catch {
    throw new Error(`Unsupported XML encoding "${enc}"`);
  }
  return dec.decode(bytes.subarray(skip));
}

/**
 * Parse XML with a single forward scan (indexOf and character loops, no backtracking regex),
 * so the time is linear in the input whatever it holds.
 */
export function parseXml(src: string): XmlNode {
  if (src.length > MAX_XML_BYTES) throw new Error("XML document too large");
  if (/<!DOCTYPE|<!ENTITY/i.test(src)) throw new Error("XML with a DTD is not accepted");
  const root: XmlNode = { name: "#root", attrs: {}, text: "", children: [] };
  const stack = [root];
  const n = src.length;
  const upTo = (end: string, from: number, what: string) => {
    const j = src.indexOf(end, from);
    if (j < 0) throw new Error(`Unterminated XML ${what}`);
    return j;
  };
  let i = 0;
  while (i < n) {
    const top = stack.at(-1)!;
    const lt = src.indexOf("<", i);
    if (lt < 0) {
      top.text += unescape(src.slice(i));
      break;
    }
    if (lt > i) top.text += unescape(src.slice(i, lt));
    if (src.startsWith("<!--", lt)) {
      i = upTo("-->", lt + 4, "comment") + 3;
    } else if (src.startsWith("<![CDATA[", lt)) {
      const j = upTo("]]>", lt + 9, "CDATA section");
      top.text += src.slice(lt + 9, j);
      i = j + 3;
    } else if (src.startsWith("<?", lt)) {
      i = upTo("?>", lt + 2, "processing instruction") + 2;
    } else if (src[lt + 1] === "!") {
      throw new Error("Unsupported XML markup");
    } else if (src[lt + 1] === "/") {
      const j = upTo(">", lt + 2, "end tag");
      const name = src.slice(lt + 2, j).trim();
      if (stack.length < 2 || top.name !== local(name)) throw new Error(`Unbalanced XML at </${name}>`);
      stack.pop();
      i = j + 1;
    } else {
      // Start tag: the closing '>' is the first one outside a quoted attribute value.
      let j = lt + 1;
      let q = "";
      for (; j < n; j++) {
        const ch = src[j];
        if (q) {
          if (ch === q) q = "";
        } else if (ch === '"' || ch === "'") q = ch;
        else if (ch === ">") break;
      }
      if (j >= n) throw new Error("Unterminated XML start tag");
      const selfClosing = src[j - 1] === "/";
      const node = startTag(src.slice(lt + 1, selfClosing ? j - 1 : j));
      top.children.push(node);
      if (!selfClosing) stack.push(node);
      i = j + 1;
    }
  }
  if (stack.length !== 1) throw new Error("Unclosed XML element");
  const el = root.children[0];
  if (!el) throw new Error("Empty XML document");
  return el;
}

/** The inside of a start tag, `name a="1" b='2'`, as a node. */
function startTag(s: string): XmlNode {
  let k = 0;
  while (k < s.length && !isSpace(s[k])) k++;
  const name = s.slice(0, k);
  if (!name) throw new Error("XML start tag without a name");
  const bad = () => new Error(`Malformed XML attribute in <${name}>`);
  const attrs: Record<string, string> = {};
  const declaration = name.includes(":") ? `xmlns:${name.slice(0, name.indexOf(":"))}` : "xmlns";
  let ns: string | undefined;
  for (;;) {
    while (k < s.length && isSpace(s[k])) k++;
    if (k >= s.length) break;
    const a = k;
    while (k < s.length && s[k] !== "=" && !isSpace(s[k])) k++;
    const key = s.slice(a, k);
    while (k < s.length && isSpace(s[k])) k++;
    if (s[k] !== "=") throw bad();
    k++;
    while (k < s.length && isSpace(s[k])) k++;
    const q = s[k];
    if (q !== '"' && q !== "'") throw bad();
    const end = s.indexOf(q, k + 1);
    if (end < 0) throw bad();
    attrs[local(key)] = unescape(s.slice(k + 1, end));
    if (key === declaration) ns = attrs[local(key)];
    k = end + 1;
  }
  return { name: local(name), ...(ns !== undefined && { ns }), attrs, text: "", children: [] };
}

/** Descendants by element path, e.g. `all(n, "Bal", "Tp")`. */
export function all(n: XmlNode | undefined, ...path: string[]): XmlNode[] {
  let cur = n ? [n] : [];
  for (const p of path) cur = cur.flatMap((c) => c.children.filter((k) => k.name === p));
  return cur;
}
export const one = (n: XmlNode | undefined, ...path: string[]) => all(n, ...path)[0];
export const val = (n: XmlNode | undefined, ...path: string[]) => one(n, ...path)?.text.trim();
