/** A minimal XML element tree: namespaces stripped, DTDs refused (no entity expansion tricks). */
export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  text: string;
  children: XmlNode[];
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

const unescape = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e: string) => {
    if (e.startsWith("#x")) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (e.startsWith("#")) return String.fromCodePoint(Number(e.slice(1)));
    return ENT[e] ?? m;
  });

const local = (s: string) => s.replace(/^.*:/, "");

export function parseXml(src: string): XmlNode {
  if (/<!DOCTYPE|<!ENTITY/i.test(src)) throw new Error("XML with a DTD is not accepted");
  const root: XmlNode = { name: "#root", attrs: {}, text: "", children: [] };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g;
  for (const m of src.matchAll(re)) {
    const top = stack.at(-1)!;
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2] !== undefined) {
      if (stack.length < 2 || top.name !== local(m[2])) throw new Error(`Unbalanced XML at </${m[2]}>`);
      stack.pop();
    } else if (m[3] !== undefined) {
      const attrs: Record<string, string> = {};
      for (const a of (m[4] ?? "").matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[local(a[1]!)] = unescape(a[2] ?? a[3] ?? "");
      const node: XmlNode = { name: local(m[3]), attrs, text: "", children: [] };
      top.children.push(node);
      if (!m[5]) stack.push(node);
    } else if (m[6] !== undefined) top.text += unescape(m[6]);
  }
  if (stack.length !== 1) throw new Error("Unclosed XML element");
  const el = root.children[0];
  if (!el) throw new Error("Empty XML document");
  return el;
}

/** Descendants by element path, e.g. `all(n, "Bal", "Tp")`. */
export function all(n: XmlNode | undefined, ...path: string[]): XmlNode[] {
  let cur = n ? [n] : [];
  for (const p of path) cur = cur.flatMap((c) => c.children.filter((k) => k.name === p));
  return cur;
}
export const one = (n: XmlNode | undefined, ...path: string[]) => all(n, ...path)[0];
export const val = (n: XmlNode | undefined, ...path: string[]) => one(n, ...path)?.text.trim();
