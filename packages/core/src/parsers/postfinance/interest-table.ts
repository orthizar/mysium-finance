import type { Word } from "../../pdf";
import { joinThousands, rappen, text } from "../common";

// The Datum / Gutschrift / Lastschrift / Saldo table both interest closings print.

type Col = "credit" | "debit" | "saldo";

/** Split a line into label and per-column amounts, by the header's right edges. */
export function cells(line: Word[], cols: { name: Col; x1: number }[], firstX: number) {
  const out: Partial<Record<Col, number>> = {};
  const label: Word[] = [];
  for (const w of joinThousands(line)) {
    const r = rappen(w.text);
    if (r === undefined || w.x0 < firstX) {
      label.push(w);
      continue;
    }
    const c = cols.reduce((a, b) => (Math.abs(b.x1 - w.x1) < Math.abs(a.x1 - w.x1) ? b : a));
    out[c.name] = r;
  }
  return { label: text(label), ...out };
}

export function header(ls: Word[][]) {
  const i = ls.findIndex((l) => /^Datum\b.*(Gutschrift|Lastschrift)/.test(text(l)));
  const h = ls[i] ?? [];
  const find = (re: RegExp) => h.find((w) => re.test(w.text));
  const cols: { name: Col; x1: number }[] = [];
  const g = find(/^Gutschrift/);
  const d = find(/^Lastschrift/);
  // "Saldo zu Ihren Gunsten" on card accounts: the column is the whole phrase.
  const sIdx = h.findIndex((w) => /^Saldo/.test(w.text));
  if (g) cols.push({ name: "credit", x1: g.x1 });
  if (d) cols.push({ name: "debit", x1: d.x1 });
  if (sIdx >= 0) cols.push({ name: "saldo", x1: h.at(-1)!.x1 });
  return { i, cols, firstX: Math.min(...cols.map((c) => c.x1)) - 90 };
}
