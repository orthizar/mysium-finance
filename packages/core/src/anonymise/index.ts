/**
 * Turns a real document into a shareable fixture (RFC 0005). Default deny: every word is replaced
 * unless it is punctuation, a currency code or boilerplate listed in the parser's README. Dates are
 * shifted and every figure is new. The output is rebuilt from nothing but page sizes and words, so
 * no metadata, image or hidden layer of the original can come along. It is returned only if it
 * reconciles and a scan finds none of the original's replaced values; otherwise this throws.
 *
 * Error messages never quote the document: a contributor may paste them into an issue.
 */
import { readFileSync } from "node:fs";
import { wordLines, type PdfText, type Word } from "../pdf";
import { joinThousands, type ParsedDoc } from "../parsers/common";
import { parse } from "../parsers";
import { registry } from "../parsers/registry";
import { francs, MERCHANTS, PERSONS, rng, spacedIban, SYNTHETIC_IBANS } from "../synthetic";
import { RULES, type Cell, type Line } from "./amounts";

export class AnonymiseError extends Error {}

export interface Fixture {
  synthetic: true;
  generator: "anonymise@1";
  parser: string;
  name: string;
  pages: PdfText["pages"];
  words: Word[];
}

export interface Anonymised {
  fixture: Fixture;
  expected: ParsedDoc;
  summary: { replaced: number; kept: number; weeks: number };
}

/** Kept everywhere: currency codes carry no identity and parsers need them. */
const CURRENCIES = new Set(["CHF", "EUR", "USD", "GBP"]);

/** A file name each parser claims; the original's name is never used (it may hold an account number). */
const NAMES: Record<string, string> = {
  rep: "REP_synthetic.pdf",
  kk: "KK_Abrechnung_synthetic.pdf",
  kk_interest: "KK_Zinsabschluss_synthetic.pdf",
  tax: "TAX_synthetic.pdf",
  cre: "CRE_synthetic.pdf",
  dep: "DEP_synthetic.pdf",
  lohnausweis: "Lohnausweis_synthetic.pdf",
};

/** The `boilerplate:` list in a parser README's front matter. */
export function boilerplate(readme: string): string[] {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(readme)?.[1] ?? "";
  const list = /(?:^|\n)boilerplate:\n((?: +- .*(?:\n|$))*)/.exec(front)?.[1] ?? "";
  return [...list.matchAll(/^ +- (.*)$/gm)].map((m) => m[1]!.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);
}

const TOKEN =
  /(?<iban>(?<![A-Z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?(?![A-Z0-9]))|(?<date>(?<![\w.])\d{2}\.\s?\d{2}\.\s?(?:\d{4}|\d{2})(?!\w|\.\d))|(?<num>(?<![\w.'’-])-?(?:\d{1,3}(?:[ '’]\d{3})+|\d+)\.\d+-?(?![\w'’]|\.\d))|(?<other>\S+)/g;

export interface Token {
  word: number;
  start: number;
  end: number;
  text: string;
  type: "iban" | "date" | "num" | "other";
  keep: boolean;
}

/** Day and month that exist. */
function calendar(date: string): boolean {
  const [d, m] = date.split(".").map(Number);
  return d! >= 1 && d! <= 31 && m! >= 1 && m! <= 12;
}

function tokenise(words: { text: string }[]): Token[] {
  return words.flatMap((w, word) =>
    [...w.text.matchAll(TOKEN)].map((m) => ({
      word,
      start: m.index,
      end: m.index + m[0].length,
      text: m[0],
      // "25.90.45" looks like a date but is some identifier: shifting it would all but keep it.
      type: (m.groups!.iban ? "iban" : m.groups!.date && calendar(m[0]) ? "date" : m.groups!.num ? "num" : "other") as Token["type"],
      keep: false,
    })),
  );
}

/**
 * Mark punctuation, currencies and boilerplate phrases (whole tokens, case-sensitive). A phrase
 * written "^…" counts only at the start of a line: headings like "12." or "Mai" are also days,
 * house numbers and surnames.
 */
function markKept(tokens: Token[], phrases: string[][]) {
  const same = (t: string, p: string) => t === p || t === `${p}:`;
  tokens.forEach((t, i) => {
    if (!/[\p{L}\p{N}]/u.test(t.text) || CURRENCIES.has(t.text)) t.keep = true;
    for (let p of phrases) {
      if (p[0]!.startsWith("^")) {
        if (i > 0) continue;
        p = [p[0]!.slice(1), ...p.slice(1)];
      }
      if (p.every((part, j) => tokens[i + j] && same(tokens[i + j]!.text, part))) for (let j = 0; j < p.length; j++) tokens[i + j]!.keep = true;
    }
  });
}

/** Letters and digits only, case and accents folded: how the leak scan compares. */
const fold = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export interface Sensitive {
  words: Set<string>;
  digits: Set<string>;
}

/**
 * Does `strings` (the pieces of one output line that are not boilerplate) hold a replaced value?
 * Long values are found anywhere, also inside longer words or split over words; values of one or
 * two characters (and short numbers) only as a whole piece.
 */
function leaks(strings: string[], s: Sensitive): boolean {
  const pieces = strings.map(fold).filter(Boolean);
  const joined = pieces.join("");
  const hit = (v: string, inside: number, across: number) =>
    pieces.some((p) => p === v || (v.length >= inside && p.includes(v))) || (v.length >= across && joined.includes(v));
  return [...s.words].some((v) => hit(v, 3, 5)) || [...s.digits].some((v) => hit(v, 6, 6));
}

function parseCell(t: string) {
  const trailing = t.endsWith("-") && !t.startsWith("-");
  const plain = t.replace(/[ '’-]/g, "");
  const dot = plain.indexOf(".");
  const dp = dot < 0 ? 0 : plain.length - dot - 1;
  const value = Number(plain.replace(".", "")) * (t.includes("-") ? -1 : 1);
  return { value, dp, trailing, separator: /[ '’]/.exec(t)?.[0] ?? "'" };
}

/** "value:dp", ignoring sign: what must not reappear. Whole francs count as amounts. */
const key = (value: number, dp: number) => (dp === 0 ? `${Math.abs(value) * 100}:2` : `${Math.abs(value)}:${dp}`);

function format(value: number, dp: number, trailing: boolean, separator: string): string {
  const a = Math.abs(value);
  const whole = () => String(Math.floor(a / 10 ** dp)).replace(/\B(?=(\d{3})+$)/g, separator);
  const s = dp === 2 ? francs(a, separator) : whole() + (dp ? `.${String(a % 10 ** dp).padStart(dp, "0")}` : "");
  return value < 0 ? (trailing ? `${s}-` : `-${s}`) : s;
}

type Random = ReturnType<typeof rng>;

/** A printed year in full. Two digits beyond next year belong to the last century. */
function fullYear(y: string): number {
  if (y.length === 4) return Number(y);
  return Number(y) <= (new Date().getFullYear() + 1) % 100 ? 2000 + Number(y) : 1900 + Number(y);
}

/** A new value of the same sign and number of digits, never one the original prints. Zero stays. */
function fresh(value: number, dp: number, used: Set<string>, r: Random): number {
  if (!value) return 0;
  const len = String(Math.abs(value)).length;
  let v = 0;
  for (let i = 0; i < 100; i++) {
    v = r.int(10 ** (len - 1), 10 ** len - 1);
    if (!used.has(key(v, dp))) break;
  }
  return Math.sign(value) * v;
}

function shiftDate(date: string, weeks: number, years: number, oldest: number): string {
  const m = /^(\d{2})(\.\s?)(\d{2})\.\s?(\d{2}|\d{4})$/.exec(date)!;
  const year = fullYear(m[4]!);
  // Anything older than the statement's own period is likely a birth date: not even shifted.
  const d = year < oldest ? new Date(Date.UTC(1970, 0, 1)) : new Date(Date.UTC(year - years, Number(m[3]) - 1, Number(m[1]) - weeks * 7));
  const two = (n: number) => String(n).padStart(2, "0");
  const y = m[4]!.length === 2 ? two(d.getUTCFullYear() % 100) : String(d.getUTCFullYear());
  return [two(d.getUTCDate()), two(d.getUTCMonth() + 1), y].join(m[2]!);
}

const letters = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : letters(Math.floor(i / 26) - 1) + letters(i % 26));

/** Consistent, collision-free placeholders for one document. */
function placeholders(sensitive: Sensitive) {
  const made = new Map<string, string>();
  const taken = new Set<string>();
  const claim = (id: string, candidates: Iterable<string>) => {
    let out = made.get(id);
    if (out !== undefined) return out;
    for (const c of candidates) {
      if (taken.has(c) || leaks(c.split(" "), sensitive)) continue;
      out = c;
      break;
    }
    if (out === undefined) fail("no placeholder is free of the document's own values");
    made.set(id, out);
    taken.add(out);
    return out;
  };
  function* names(person: boolean) {
    yield* person ? PERSONS : MERCHANTS;
    for (const stem of ["Platzhalter", "Qx", "Zq"]) for (let i = 0; i < 2000; i++) yield `${person ? stem.toUpperCase() : stem} ${letters(i)}`;
  }
  let ibans = 0;
  return {
    text(original: string) {
      const caps = original === original.toUpperCase() && /\p{Lu}/u.test(original);
      const out = claim(`t:${original}`, names(caps && original.includes(" ")));
      return caps ? out.toUpperCase() : out;
    },
    /** Same punctuation and length: digits become 0…0n, letters X. */
    identifier(original: string) {
      const n = (original.match(/\d/g) ?? []).length;
      function* shaped() {
        for (let i = 1; i < 500; i++) {
          const digits = [...String(i).padStart(n, "0").slice(-n)];
          yield original.replace(/\p{L}/gu, i < 100 ? "X" : "Q").replace(/\d/g, () => digits.shift()!);
        }
      }
      return claim(`i:${original}`, shaped());
    },
    iban(original: string) {
      const compact = original.replace(/ /g, "");
      // Few allow-listed IBANs exist, so different accounts may share one.
      const free = SYNTHETIC_IBANS.filter((i) => !sensitive.digits.has(fold(i)));
      let out = made.get(`b:${compact}`);
      if (!out) made.set(`b:${compact}`, (out = free[ibans++ % free.length]));
      if (!out) fail("no synthetic IBAN is free");
      return original.includes(" ") ? spacedIban(out) : out;
    },
    isin(original: string) {
      return claim(`n:${original}`, Array.from({ length: 999 }, (_, i) => `CH${String(i + 1).padStart(10, "0")}`));
    },
  };
}

/** A Swiss IBAN may arrive as several words; as one it keeps its shape and the parser still reads it. */
function joinIban(words: Word[]): Word[] {
  const joined = words.map((w) => w.text).join(" ");
  const m = /(?<![A-Z0-9])CH\d{2}(?: ?\d{4}){4} ?\d(?!\d)/.exec(joined);
  if (!m) return words;
  // Word texts may hold spaces themselves, so count characters.
  let first = -1;
  let last = -1;
  let start = 0;
  words.forEach((w, i) => {
    const end = start + w.text.length;
    if (first < 0 && m.index < end) first = i;
    if (last < 0 && m.index + m[0].length <= end) last = i;
    start = end + 1;
  });
  if (first === last) return words;
  const part = words.slice(first, last + 1);
  const one = { ...part[0]!, text: part.map((w) => w.text).join(" "), x1: part.at(-1)!.x1 };
  return [...words.slice(0, first), one, ...words.slice(last + 1)];
}

interface Row extends Line {
  words: Word[];
  tokens: Token[];
}

function rows(pdf: PdfText, parserId: string, phrases: string[][]): Row[] {
  const edge = (pdf.pages[0]?.width ?? 595) * 0.8;
  const salary = parserId === "ch.lohnausweis";
  return wordLines(pdf.words).map((raw) => {
    let words = joinIban(joinThousands(raw));
    if (salary) {
      // The figure column may be letter-spaced ("4 0 0 0"): one figure per line, as the parser reads it.
      const right = words.filter((w) => w.x0 >= edge && /^[\d\s'’.,-]+$/.test(w.text));
      if (right.length > 1) {
        const one = { ...right[0]!, text: right.map((w) => w.text).join(""), x1: right.at(-1)!.x1 };
        words = [...words.filter((w) => !right.includes(w)), one].sort((a, b) => a.x0 - b.x0);
      }
    }
    const tokens = tokenise(words);
    markKept(tokens, phrases);
    // Whole francs in the salary certificate's figure column are amounts too.
    if (salary) for (const t of tokens) if (!t.keep && words[t.word]!.x0 >= edge && /^-?\d[\d'’]*$/.test(t.text)) t.type = "num";
    return { page: words[0]!.page, text: words.map((w) => w.text).join(" "), words, tokens, cells: [] };
  });
}

/** One attempt with one set of random values. */
function attempt(pdf: PdfText, parserId: string, phrases: string[][], r: Random, weeks: number, years: number) {
  const lines = rows(pdf, parserId, phrases);
  const all = lines.flatMap((l) => l.tokens);
  const sensitive: Sensitive = { words: new Set(), digits: new Set() };
  const used = new Set<string>();
  for (const t of all) {
    if (t.keep || t.type === "date") continue;
    if (t.type === "num") {
      const c = parseCell(t.text);
      if (c.value) used.add(key(c.value, c.dp));
    } else if (t.type === "iban" || /\d/.test(t.text)) sensitive.digits.add(fold(t.text));
    else sensitive.words.add(fold(t.text));
  }
  // Runs of zeros identify nobody, and account numbers printed in groups hold many.
  for (const d of sensitive.digits) if (/^0+$/.test(d)) sensitive.digits.delete(d);
  sensitive.words.delete("");
  sensitive.digits.delete("");
  // The statement's own year: the latest date that is not in the future.
  const thisYear = new Date().getFullYear();
  const printed = all.filter((t) => t.type === "date").map((t) => fullYear(/\d+$/.exec(t.text)![0]));
  const maxYear = Math.max(0, ...printed.filter((y) => y <= thisYear + 1));
  const make = placeholders(sensitive);

  // Figures first: new values everywhere, then the parser's rule derives the totals.
  const figures = new Map<Token, Cell & { trailing: boolean; separator: string; whole: boolean }>();
  for (const l of lines) {
    for (const t of l.tokens) {
      if (t.keep || t.type !== "num") continue;
      const c = parseCell(t.text);
      const whole = c.dp === 0;
      // Whole francs stay whole francs, held in Rappen so that rules can add them.
      const next = fresh(c.value, c.dp, used, r);
      const cell = { ...c, dp: whole ? 2 : c.dp, value: whole ? next * 100 : next, x1: l.words[t.word]!.x1, whole };
      figures.set(t, cell);
      l.cells.push(cell);
    }
  }
  RULES[parserId]!(lines);

  const words: Word[] = [];
  let replaced = 0;
  let kept = 0;
  for (const l of lines) {
    l.words.forEach((w, i) => {
      const own = l.tokens.filter((t) => t.word === i);
      let out = "";
      let at = 0;
      let changed = false;
      for (let k = 0; k < own.length; k++) {
        const t = own[k]!;
        let end = t.end;
        let value = t.text;
        if (t.keep) kept++;
        else if (t.type === "date") value = shiftDate(t.text, weeks, years, maxYear - 1);
        else {
          replaced++;
          const f = figures.get(t);
          if (f) value = f.whole ? format(Math.round(f.value / 100), 0, f.trailing, f.separator) : format(f.value, f.dp, f.trailing, f.separator);
          else if (t.type === "iban") value = make.iban(t.text);
          // A title's year ("Zinsabschluss 2025"); an older one could be a year of birth.
          else if (/^20\d\d$/.test(t.text) && Number(t.text) >= maxYear - 1 && /^(Zinsabschluss|E-Steuerauszug)$/.test(l.tokens[l.tokens.indexOf(t) - 1]?.text ?? "")) value = String(Number(t.text) - Math.max(years, 1));
          else if (/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(t.text)) value = make.isin(t.text);
          else if (/^\d+(,\d+)?%$/.test(t.text)) value = t.text.replace(/\d/g, () => String(r.int(1, 9)));
          else {
            // A run of words (or of numbers) is one value: "Pizzeria Roma", "0000 0000 0000".
            const digit = /\d/.test(t.text);
            while (own[k + 1] && !own[k + 1]!.keep && own[k + 1]!.type === "other" && /\d/.test(own[k + 1]!.text) === digit) {
              end = own[++k]!.end;
              replaced++;
            }
            const phrase = w.text.slice(t.start, end);
            value = digit ? make.identifier(phrase) : make.text(phrase);
          }
        }
        changed ||= value !== w.text.slice(t.start, end);
        out += w.text.slice(at, t.start) + value;
        at = end;
      }
      out += w.text.slice(at);
      let { x0, x1 } = w;
      if (changed) {
        const width = ((w.x1 - w.x0) / Math.max(w.text.length, 1)) * out.length;
        // A figure is right-aligned to its column; text keeps its left edge and stays clear of the next word.
        if (own.length === 1 && own[0]!.type === "num") x0 = x1 - width;
        else {
          const next = l.words[i + 1];
          x1 = Math.max(x0 + 1, next ? Math.min(x0 + width, next.x0 - 2) : x0 + width);
        }
      }
      const round = (n: number) => Math.round(n * 100) / 100;
      words.push({ page: w.page, text: out, x0: round(x0), y0: round(w.y0), x1: round(x1), y1: round(w.y1) });
    });
  }
  return { words, used, sensitive, replaced, kept };
}

function fail(message: string): never {
  throw new AnonymiseError(message);
}

/**
 * The check on the finished words, independent of how they were built: every token is boilerplate,
 * a date, a figure the original does not print, or free of the original's replaced values; and the
 * parsed result holds none of the original amounts.
 */
export function scan(words: Word[], expected: unknown, phrases: string[][], used: Set<string>, sensitive: Sensitive) {
  for (const line of wordLines(words)) {
    const tokens = tokenise(line);
    markKept(tokens, phrases);
    const rest: string[] = [];
    for (const t of tokens) {
      if (t.keep || t.type === "date") continue;
      if (t.type === "num") {
        const c = parseCell(t.text);
        if (c.value && used.has(key(c.value, c.dp))) fail("an original amount is still in the output");
      } else rest.push(t.text);
    }
    if (leaks(rest, sensitive)) fail("a replaced value is still in the output");
  }
  const walk = (v: unknown, name = "") => {
    // Counts and yes/no results are not amounts.
    if (typeof v === "number" && v && name !== "payments" && used.has(key(Math.round(v), 2))) fail("an original amount is in the expected result");
    else if (v && typeof v === "object") {
      for (const [k, child] of Object.entries(v)) if (k !== "boxes" && k !== "box") walk(child, k);
    }
  };
  walk(expected);
}

const counts = (r: ParsedDoc) => (r.kind === "evidence" ? `${r.trades.length}/${r.holdings.length}` : `${r.txns.length}`);

export function anonymise(pdf: PdfText, parserId: string, seed = crypto.getRandomValues(new Uint32Array(1))[0]!): Anonymised {
  const parser = registry.find((p) => p.id === parserId);
  if (!parser || !RULES[parserId]) fail(`unknown parser; use one of: ${Object.keys(RULES).join(", ")}`);
  const run = (input: PdfText): ParsedDoc | undefined => {
    try {
      return parse(parser.kind, input);
    } catch {
      return undefined; // the message could quote the document
    }
  };
  const original = run(pdf);
  if (!original?.reconciled) fail(`the original does not reconcile with ${parserId}; fix the parser first (scripts/check.ts)`);
  const readme = readFileSync(new URL(`../parsers/${parserId.replace(".", "/")}/README.md`, import.meta.url), "utf8");
  const phrases = boilerplate(readme).map((p) => p.split(/\s+/));
  if (!phrases.length) fail(`${parserId} lists no boilerplate in its README`);

  const r = rng(seed);
  const name = NAMES[parser.kind] ?? `${parser.kind}_synthetic.pdf`;
  let reason = "the anonymised document does not reconcile";
  for (let i = 0; i < 60; i++) {
    // A salary certificate covers a calendar year, so it moves by years; the rest by whole weeks.
    const years = parser.docType === "salary" ? r.int(1, 3) : 0;
    const weeks = years ? 0 : r.int(5, 100);
    try {
      const out = attempt(pdf, parserId, phrases, r, weeks, years);
      const fixture: Fixture = {
        synthetic: true,
        generator: "anonymise@1",
        parser: parserId,
        name,
        pages: pdf.pages.map((p) => ({ width: Math.round(p.width * 100) / 100, height: Math.round(p.height * 100) / 100 })),
        words: out.words,
      };
      const input = { pages: fixture.pages, words: fixture.words };
      const expected = run(input);
      if (!expected?.reconciled || counts(expected) !== counts(original)) {
        reason = "the anonymised document does not reconcile";
        continue;
      }
      if (parser.detect({ name, mime: "application/pdf", pdf: input })?.confidence !== 0.9) {
        reason = "the parser no longer recognises the anonymised document (title missing from the boilerplate?)";
        continue;
      }
      scan(out.words, expected, phrases, out.used, out.sensitive);
      return { fixture, expected, summary: { replaced: out.replaced, kept: out.kept, weeks } };
    } catch (e) {
      if (!(e instanceof AnonymiseError)) fail("internal error while anonymising");
      reason = e.message;
    }
  }
  return fail(reason);
}
