// Overlapping documents (RFC 0013). Every document that reconciles with its own totals is accepted;
// a booking another one already stored is not stored again but gains this document as a further
// source. Lines and bookings match on account, currency, booking date and amount, with multiplicity,
// never on the wording. Where the documents contradict each other the newer one is held.
import { chained } from "./periods";

/** A statement of one account: the one being read, or a stored one. */
export interface Doc {
  file: string;
  /** files.kind */
  kind: string;
  start?: string | null;
  end?: string | null;
  opening: number;
  closing: number;
}

export interface Line {
  date: string;
  amount: number;
  text: string;
}

/** A stored booking and the files that show it. */
export interface Known extends Line {
  id: string;
  fileId: string;
  shownBy: string[];
}

const within = (d: Doc, day: string) => (d.start ?? "") <= day && day <= (d.end ?? "9999-12-31");

/**
 * Whether `day` is where one of the two starts as the other ends, with the balances chaining: each
 * holds its own bookings of that day. Yuh prints periods that include both end days, so never there.
 */
const boundary = (a: Doc, b: Doc, day: string) => a.kind !== "yuh" && b.kind !== "yuh" && ((chained(a, b) && day === b.start) || (chained(b, a) && day === a.start));

/**
 * Whether the document claims to show every booking of `day`. A camt.053 without a period element
 * starts on the day of its opening balance, and a CSV export runs from its first booking to its last.
 */
const complete = (d: Doc, day: string) =>
  !!d.start && !!d.end && within(d, day) && !(day === d.start && (d.kind === "camt053" || d.kind === "csv")) && !(day === d.end && d.kind === "csv");

const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
/** How alike two texts are; only used to pick among bookings of the same date and amount. */
function likeness(a: string, b: string): number {
  const [x, y] = [words(a), words(b)];
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / (x.size + y.size - shared || 1);
}

/**
 * The stored booking each line is, or undefined where it is new. A booking stands for one line only.
 * `base` is the dedupe key without its counter: a line worded exactly like a stored booking is that
 * booking even where the periods of the documents do not meet (card bills, as before).
 */
export function matchLines<K extends Known>(next: Doc, lines: readonly Line[], books: readonly K[], docs: readonly Doc[], base: (l: Line | K) => string): (K | undefined)[] {
  const byFile = new Map<string, Doc[]>();
  for (const d of docs) byFile.set(d.file, [...(byFile.get(d.file) ?? []), d]);
  const fits = (l: Line, b: K) => {
    if (l.date !== b.date || l.amount !== b.amount) return false;
    const shown = b.shownBy.flatMap((f) => byFile.get(f) ?? []).filter((d) => within(d, l.date));
    if (shown.some((d) => boundary(d, next, l.date))) return false;
    return base(l) === base(b) || (within(next, l.date) && shown.length > 0);
  };
  const pairs = lines.flatMap((l, i) => books.flatMap((b, j) => (fits(l, b) ? [{ i, j, score: base(l) === base(b) ? 2 : likeness(l.text, b.text) }] : [])));
  const out: (K | undefined)[] = lines.map(() => undefined);
  const used = new Set<number>();
  for (const p of pairs.sort((a, b) => b.score - a.score || a.i - b.i || a.j - b.j)) {
    if (out[p.i] || used.has(p.j)) continue;
    out[p.i] = books[p.j];
    used.add(p.j);
  }
  return out;
}

export interface Contradictions {
  /** Stored bookings on days the new document fully covers that it does not show. */
  missing: number;
  /** Lines of the new document that another one, which fully covers their day, does not show. */
  extra: number;
  /** Stored documents whose balance at the end of a common day differs. */
  balance: number;
  /** The stored files involved. */
  files: string[];
}

export function contradictions<K extends Known>(next: Doc, lines: readonly Line[], books: readonly K[], docs: readonly Doc[], matched: readonly (K | undefined)[]): Contradictions {
  const files = new Set<string>();
  const taken = new Set(matched.flatMap((b) => (b ? [b.id] : [])));

  let missing = 0;
  for (const b of books) {
    if (taken.has(b.id) || !complete(next, b.date)) continue;
    const shown = docs.filter((d) => b.shownBy.includes(d.file) && within(d, b.date));
    // Only on the shared day of two chained statements may the other one's booking be absent here.
    if (shown.length && shown.every((d) => boundary(d, next, b.date))) continue;
    missing++;
    for (const f of b.shownBy) files.add(f);
  }

  let extra = 0;
  lines.forEach((l, i) => {
    if (matched[i]) return;
    const covering = docs.filter((d) => complete(d, l.date) && !boundary(d, next, l.date));
    if (!covering.length) return;
    extra++;
    for (const d of covering) files.add(d.file);
  });

  let balance = 0;
  for (const d of docs) {
    // What the stored document shows. One whose lines do not add up to its balances (stored before
    // every source was recorded) cannot be compared.
    const own = books.filter((b) => b.shownBy.includes(d.file) && within(d, b.date));
    if (own.reduce((a, b) => a + b.amount, d.opening) !== d.closing) continue;
    if (!d.start || !d.end || !next.start || !next.end) continue;
    const [from, to] = [d.start > next.start ? d.start : next.start, d.end < next.end ? d.end : next.end];
    const at = (doc: Doc, ls: readonly Line[], day: string) => ls.reduce((a, l) => (l.date <= day ? a + l.amount : a), doc.opening);
    const days = [from, to, ...[...lines, ...own].map((l) => l.date)].filter((day) => from <= day && day <= to);
    // A CSV's last day may be cut off; the day two statements chain on is split between them.
    const comparable = days.filter((day) => !(next.kind === "csv" && day === next.end) && !(d.kind === "csv" && day === d.end) && !boundary(d, next, day));
    if (comparable.some((day) => at(next, lines, day) !== at(d, own, day))) {
      balance++;
      files.add(d.file);
    }
  }
  return { missing, extra, balance, files: [...files] };
}
