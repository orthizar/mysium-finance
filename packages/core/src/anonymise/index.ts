/**
 * Turns a real document into a shareable fixture (RFC 0005). PDFs only: text parsers
 * (`input: "text"`, camt.053 and CSV) have no anonymiser, and every other parser needs a rule in
 * amounts.ts. Default deny: every word is replaced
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
  pillar3a: "pillar3a_synthetic.pdf",
  yuh: "CP_REL_synthetic.pdf",
};

/**
 * The parsers this tool covers: all that read a PDF's words, so a new one needs a rule to pass the tests.
 * A tax statement's figures are in the XML it carries, which rewriting words would leave as they are,
 * so it has no rule and `pdfParser` refuses it. The Swissquote and Revolut layouts have none yet.
 */
const NO_RULE = new Set(["ch.ech0196", "swissquote.dividends", "swissquote.interest", "swissquote.portfolio", "revolut.crypto"]);
export const pdfParsers = () => registry.filter((p) => p.input !== "text" && !NO_RULE.has(p.id));

/** The PDF parser `id`, or why it cannot be used. */
export function pdfParser(id: string) {
  const parser = registry.find((p) => p.id === id);
  if (parser?.input === "text")
    fail(`${parser.id} reads a text export, not a PDF: the anonymiser handles PDFs only. Do not share the export; write a fixture by hand with invented values`);
  if (!parser) fail(`unknown parser; use one of: ${pdfParsers().map((p) => p.id).join(", ")}`);
  if (!RULES[parser.id]) fail(`${parser.id} has no anonymiser rule yet; add one to RULES in src/anonymise/amounts.ts`);
  return parser;
}

/** The `boilerplate:` list in a parser README's front matter. */
export function boilerplate(readme: string): string[] {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(readme)?.[1] ?? "";
  const list = /(?:^|\n)boilerplate:\n((?: +- .*(?:\n|$))*)/.exec(front)?.[1] ?? "";
  return [...list.matchAll(/^ +- (.*)$/gm)].map((m) => m[1]!.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);
}

const TOKEN =
  /(?<iban>(?<![A-Z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?(?![A-Z0-9]))|(?<date>(?<![\w.])\d{2}\.\s?\d{2}\.\s?(?:\d{4}|\d{2})(?!\w|\.\d))|(?<num>(?<![\w.'’-])-?(?:\d{1,3}(?:[ '’]\d{3})+|\d{1,3}(?:,\d{3})+|\d+)\.\d+-?(?![\w'’]|\.\d))|(?<other>\S+)/g;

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

/** Punctuation that cannot spell anything. Every other symbol is replaced like a word. */
const PUNCTUATION = /^[-–—\/\\|:.,;!?()[\]<>+=*%&'"’‘“”«»·•°#¹²³]+$/;

/** What a template's placeholder stands for. None of them is kept by matching. */
const SLOTS: Partial<Record<string, (t: Token) => boolean>> = {
  "{d}": (t) => t.type === "date",
  "{n}": (t) => t.type === "num" || /^-?\d[\d'’]*$/.test(t.text),
  "{i}": (t) => /\d/.test(t.text),
  "{b}": (t) => t.type === "iban",
  "{y}": (t) => /^(19|20)\d\d$/.test(t.text),
};

/** The indices of the literal words if `pattern` matches from `i`, else undefined. */
function match(tokens: Token[], i: number, pattern: string[], toEnd: boolean): number[] | undefined {
  const [head, ...rest] = pattern;
  if (head === undefined) return !toEnd || i === tokens.length ? [] : undefined;
  if (head === "{*}" || head === "{i+}") {
    const least = head === "{*}" ? 0 : 1;
    for (let j = i + least; j <= tokens.length; j++) {
      if (head === "{i+}" && !SLOTS["{i}"]!(tokens[j - 1]!)) return undefined;
      const found = match(tokens, j, rest, toEnd);
      if (found) return found;
    }
    return undefined;
  }
  const t = tokens[i];
  if (!t) return undefined;
  // A page number is kept: a parser counts the pages by it.
  if (head === "{p}") {
    const found = /^\d{1,3}$/.test(t.text) ? match(tokens, i + 1, rest, toEnd) : undefined;
    return found && [i, ...found];
  }
  const slot = SLOTS[head];
  if (slot ? !slot(t) : t.text !== head && t.text !== `${head}:`) return undefined;
  const found = match(tokens, i + 1, rest, toEnd);
  return found && (slot ? found : [i, ...found]);
}

/**
 * Mark punctuation, currencies and boilerplate (case-sensitive). A plain phrase counts anywhere; a
 * template starting "^" only from the start of the line, and one ending "$" only up to its end.
 * Single words are surnames too (Preis, Kurs, Mai), so READMEs may list them only as "^ … $".
 */
function markKept(tokens: Token[], phrases: string[][]) {
  for (const t of tokens) if (PUNCTUATION.test(t.text) || CURRENCIES.has(t.text)) t.keep = true;
  for (const phrase of phrases) {
    const fromStart = phrase[0] === "^";
    const toEnd = phrase.at(-1) === "$";
    const pattern = phrase.slice(fromStart ? 1 : 0, toEnd ? -1 : undefined);
    for (let i = 0; i < (fromStart ? 1 : tokens.length); i++) {
      for (const k of match(tokens, i, pattern, toEnd) ?? []) tokens[k]!.keep = true;
    }
  }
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
  const plain = t.replace(/[ '’,-]/g, "");
  const dot = plain.indexOf(".");
  const dp = dot < 0 ? 0 : plain.length - dot - 1;
  const value = Number(plain.replace(".", "")) * (t.includes("-") ? -1 : 1);
  return { value, dp, trailing, separator: /[ '’,]/.exec(t)?.[0] ?? "'" };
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

function shiftDate(date: string, weeks: number, oldest: number): string {
  const m = /^(\d{2})(\.\s?)(\d{2})\.\s?(\d{2}|\d{4})$/.exec(date)!;
  const year = fullYear(m[4]!);
  // Anything older than the statement's own period is likely a birth date: not even shifted.
  const d = year < oldest ? new Date(Date.UTC(1970, 0, 1)) : new Date(Date.UTC(year, Number(m[3]) - 1, Number(m[1]) - weeks * 7));
  const two = (n: number) => String(n).padStart(2, "0");
  const y = m[4]!.length === 2 ? two(d.getUTCFullYear() % 100) : String(d.getUTCFullYear());
  return [two(d.getUTCDate()), two(d.getUTCMonth() + 1), y].join(m[2]!);
}

/**
 * A salary certificate's dates are personal to the day (entry, exit, a child's birthday). Each gets
 * a random day of its moved year, in the original order, never a day and month the original prints.
 */
function salaryDates(dates: string[], years: number, oldest: number, r: Random): (date: string) => string {
  const parts = (date: string) => {
    const [d, m, y] = date.split(".").map((p) => p.trim()) as [string, string, string];
    return { d: Number(d), m: Number(m), y: fullYear(y), short: y.length === 2, gap: /\.(\s?)/.exec(date)![1]! };
  };
  const two = (n: number) => String(n).padStart(2, "0");
  const iso = (date: string) => {
    const p = parts(date);
    return `${p.y}-${two(p.m)}-${two(p.d)}`;
  };
  const printed = new Set(dates.map((date) => iso(date).slice(5)));
  const to = new Map<string, Date>();
  const all = [...new Set(dates.map(iso))].sort();
  for (const year of new Set(all.map((d) => Number(d.slice(0, 4))))) {
    const own = all.filter((d) => d.startsWith(`${year}-`));
    const picked = new Set<number>();
    while (picked.size < Math.min(own.length, 300)) {
      const day = new Date(Date.UTC(year - years, 0, r.int(1, 365)));
      if (!printed.has(day.toISOString().slice(5, 10))) picked.add(day.getTime());
    }
    [...picked].sort((a, b) => a - b).forEach((t, i) => to.set(own[i]!, new Date(t)));
  }
  return (date) => {
    const p = parts(date);
    // Older than the document's own period: likely a birth date.
    const d = p.y < oldest ? new Date(Date.UTC(1970, 0, 1)) : (to.get(iso(date)) ?? new Date(Date.UTC(1970, 0, 1)));
    const y = p.short ? two(d.getUTCFullYear() % 100) : String(d.getUTCFullYear());
    return [two(d.getUTCDate()), two(d.getUTCMonth() + 1), y].join(`.${p.gap}`);
  };
}

/** A line about a birth: its dates are dropped, not moved. */
const BIRTH = /(?<!\p{L})(geb(?!\p{L})|geboren|Geburt|né(e|\(e\))?(?!\p{L})|nat[oa](?!\p{L})|naissance|nascita)/iu;

/** "Versicherte Person …", or an insured person's dotted number. */
const INSURED = /^Versicherte Person\b|(?<!\d)\d\.\d{3}\.\d{3}\.\d{2}(?!\d)/;

const letters = (i: number): string => (i < 26 ? String.fromCharCode(65 + i) : letters(Math.floor(i / 26) - 1) + letters(i % 26));

/** Consistent, collision-free placeholders for one document. */
function placeholders(sensitive: Sensitive) {
  const made = new Map<string, string>();
  const taken = new Set<string>();
  const claim = (id: string, candidates: Iterable<string>) => {
    let out = made.get(id);
    if (out !== undefined) return out;
    for (const c of candidates) {
      if (taken.has(c)) continue;
      // Remembered either way: a long document asks for many, and each check reads all its values.
      taken.add(c);
      if (leaks(c.split(" "), sensitive)) continue;
      out = c;
      break;
    }
    if (out === undefined) fail("no placeholder is free of the document's own values");
    made.set(id, out);
    taken.add(out);
    return out;
  };
  function* names() {
    yield* [...MERCHANTS, ...PERSONS];
    for (const stem of ["Platzhalter", "Qx", "Zq"]) for (let i = 0; i < 2000; i++) yield `${stem} ${letters(i)}`;
  }
  /** One of three shapes, chosen by what a parser needs to read; never the original's. */
  function* identifiers(original: string) {
    const account = /^[\d ]+$/.test(original) && original.replace(/ /g, "").length >= 12;
    const dotted = /^\d+([.-]\d+)+$/.test(original);
    // A year's statement has a reference on every one of its hundreds of rows.
    for (let i = 1; i < 10_000; i++) {
      const n = String(i).padStart(4, "0");
      yield account ? `0000 0000 ${n}` : dotted ? `000.000.${n.slice(1)}` : `ID${n}`;
    }
  }
  let ibans = 0;
  return {
    text: (original: string) => claim(`t:${original}`, names()),
    identifier: (original: string) => claim(`i:${original}`, identifiers(original)),
    iban(original: string) {
      const compact = original.replace(/ /g, "");
      // Few allow-listed IBANs exist, so different accounts may share one.
      const free = SYNTHETIC_IBANS.filter((i) => !sensitive.digits.has(fold(i)));
      let out = made.get(`b:${compact}`);
      if (!out) made.set(`b:${compact}`, (out = free[ibans++ % free.length]));
      if (!out) fail("no synthetic IBAN is free");
      return spacedIban(out);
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

const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

const numericDates = (s: string) =>
  s.replace(/(?<!\d)(\d{1,2})\. (\p{L}+) (\d{4})(?!\d)/gu, (all, d: string, month: string, y: string) => {
    const m = MONTHS.indexOf(month) + 1;
    return m ? `${d.padStart(2, "0")}.${String(m).padStart(2, "0")}.${y}` : all;
  });

interface Row extends Line {
  words: Word[];
  tokens: Token[];
}

function rows(pdf: PdfText, parserId: string, phrases: string[][]): Row[] {
  const edge = (pdf.pages[0]?.width ?? 595) * 0.8;
  const salary = parserId === "ch.lohnausweis";
  return wordLines(pdf.words).map((raw) => {
    let words = joinIban(joinThousands(raw));
    // Dates written out ("1. März 2023") become figures, so that they move with the rest.
    if (parserId === "yuh.statement") words = words.map((w) => ({ ...w, text: numericDates(w.text) }));
    if (salary) {
      // The figure column may be letter-spaced ("4 0 0 0"): one figure per line, as the parser reads it.
      const right = words.filter((w) => w.x0 >= edge && /^[\d\s'’.,-]+$/.test(w.text));
      if (right.length > 1) {
        const one = { ...right[0]!, text: right.map((w) => w.text).join(""), x1: right.at(-1)!.x1 };
        words = [...words.filter((w) => !right.includes(w)), one].sort((a, b) => a.x0 - b.x0);
      }
    }
    const read = (ws: Word[]) => {
      const tokens = tokenise(ws);
      markKept(tokens, phrases);
      // Whole francs in the salary certificate's figure column are amounts too.
      if (salary) for (const t of tokens) if (!t.keep && ws[t.word]!.x0 >= edge && /^-?\d[\d'’]*$/.test(t.text)) t.type = "num";
      return tokens;
    };
    words = mergeReplaced(words, read(words));
    return { page: words[0]!.page, text: words.map((w) => w.text).join(" "), words, tokens: read(words), cells: [] };
  });
}

/**
 * Neighbouring words that are replaced as a whole become one: otherwise the start of the second
 * would still tell how long the first was. Only across a word gap (up to the font's size), so
 * columns stay apart.
 */
function mergeReplaced(words: Word[], tokens: Token[]): Word[] {
  const kind = (i: number) => {
    const own = tokens.filter((t) => t.word === i);
    if (!own.length || own.some((t) => t.keep || t.type !== "other")) return undefined;
    return own.every((t) => /\d/.test(t.text)) ? "identifier" : own.some((t) => /\d/.test(t.text)) ? undefined : "text";
  };
  const out: Word[] = [];
  let open: string | undefined;
  words.forEach((w, i) => {
    const last = out.at(-1);
    const k = kind(i);
    if (last && k && k === open && w.x0 - last.x1 < last.y1 - last.y0) out[out.length - 1] = { ...last, text: `${last.text} ${w.text}`, x1: w.x1 };
    else out.push(w);
    open = k;
  });
  return out;
}

/** One attempt with one set of random values. */
function attempt(pdf: PdfText, parserId: string, phrases: string[][], r: Random, weeks: number, years: number) {
  // On a health statement the line naming the insured person carries their date of birth.
  const insured = registry.find((p) => p.id === parserId)?.docType === "insurance";
  const lines = rows(pdf, parserId, phrases);
  const all = lines.flatMap((l) => l.tokens);
  // The statement's own year: the latest date that is not in the future.
  const thisYear = new Date().getFullYear();
  const printed = all.filter((t) => t.type === "date").map((t) => fullYear(/\d+$/.exec(t.text)![0]));
  const maxYear = Math.max(0, ...printed.filter((y) => y <= thisYear + 1));
  // Far beyond it, "12.05.2087" is no date but some code.
  for (const t of all) if (t.type === "date" && fullYear(/\d+$/.exec(t.text)![0]) > maxYear + 10) t.type = "other";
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
  const make = placeholders(sensitive);
  const printedDates = all.filter((t) => !t.keep && t.type === "date").map((t) => t.text);
  const moved = years ? salaryDates(printedDates, years, maxYear - 1, r) : (date: string) => shiftDate(date, weeks, maxYear - 1);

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
      let placeheld = false;
      for (let k = 0; k < own.length; k++) {
        const t = own[k]!;
        let end = t.end;
        let value = t.text;
        if (t.keep) kept++;
        else if (t.type === "date") value = BIRTH.test(l.text) || (insured && INSURED.test(l.text)) ? t.text.replace(/^.*?(\d+)$/, (_, y: string) => `01.01.${y.length === 2 ? "70" : "1970"}`) : moved(t.text);
        else {
          replaced++;
          const f = figures.get(t);
          placeheld ||= !f;
          if (f) value = f.whole ? format(Math.round(f.value / 100), 0, f.trailing, f.separator) : format(f.value, f.dp, f.trailing, f.separator);
          else if (t.type === "iban") value = make.iban(t.text);
          // A title's year ("Zinsabschluss 2025"); an older one could be a year of birth.
          else if (/^20\d\d$/.test(t.text) && Number(t.text) >= maxYear - 1 && /^(Zinsabschluss|E-Steuerauszug|Kostenbeteiligung|Jahr|Année|Anno)$/.test(l.tokens[l.tokens.indexOf(t) - 1]?.text ?? "")) value = String(Number(t.text) - Math.max(years, 1));
          else if (/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(t.text)) value = make.isin(t.text);
          else if (/^\d+(,\d+)?%$/.test(t.text)) value = `${r.int(1, 9)},${r.int(1, 9)}%`;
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
        // A placeholder's width comes from the font size, not from how wide the original was.
        const width = (placeheld ? (w.y1 - w.y0) * 0.5 : (w.x1 - w.x0) / Math.max(w.text.length, 1)) * out.length;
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
    else if (v && typeof v === "object" && (v as { unit?: string }).unit !== "count") {
      for (const [k, child] of Object.entries(v)) if (k !== "boxes" && k !== "box") walk(child, k);
    }
  };
  walk(expected);
}

const counts = (r: ParsedDoc) => (r.kind === "evidence" ? `${r.trades.length}/${r.holdings.length}` : [r, ...(r.others ?? [])].map((s) => s.txns.length).join("/"));

export function anonymise(pdf: PdfText, parserId: string, seed = crypto.getRandomValues(new Uint32Array(1))[0]!): Anonymised {
  const parser = pdfParser(parserId);
  // A font may draw letters at private or unassigned code points: they cannot be judged.
  if (pdf.words.some((w) => /[\p{Co}\p{Cn}]/u.test(w.text))) fail("the document uses private-use or unassigned characters, which cannot be checked");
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
