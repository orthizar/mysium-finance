/**
 * Swiss e-tax statement eCH-0196 (RFC 0008), from any issuer. It restates balances and income that
 * are already on the account statements, so it is evidence, never bookings.
 *
 * Every total in the XML must equal the sum of its positions, without tolerance (expenses excepted). Amounts are exact
 * decimals: they are summed as scaled integers and rounded once, half up (DIN 1333). If anything
 * does not add up or is unknown, the result carries no positions and no totals.
 */
import { wordLines, type PdfText } from "../../../pdf";
import { check, evidence, joinThousands, text, total, type Check, type ParsedEvidence, type ParsedHolding } from "../../common";
import type { Parser } from "../../contract";
import { all, one, parseXml, type XmlNode } from "../../xml";
import { isTaxStatement } from "./source";

const NAMESPACE = "http://www.ech.ch/xmlns/eCH-0196/2";
/** The XSD of V2.2.0 allows any integer; the standard names 21 (V2.1) and 22 (V2.2). */
const MINOR_VERSIONS = new Set(["21", "22"]);
/** eCH-0007 cantonAbbreviationType. */
const CANTONS = new Set("ZH BE LU UR SZ OW NW GL ZG FR SO BS BL SH AR AI SG GR AG TG TI VD VS NE GE JU".split(" "));

/** Decimals kept: amounts are integers in units of 10^-SCALE francs. */
const SCALE = 12;

class Refused extends Error {}

interface Amount {
  v: bigint;
  /** Decimals as written. */
  dp: number;
}

function amount(node: XmlNode, name: string): Amount | undefined {
  const s = node.attrs[name]?.trim();
  if (s === undefined) return undefined;
  const m = /^([+-]?)(\d{0,15})(?:\.(\d{0,12}))?$/.exec(s);
  if (!m || !(m[2] || m[3])) throw new Refused(`${node.name}/@${name} is not a decimal number`);
  const frac = m[3] ?? "";
  const v = BigInt((m[2] || "0") + frac.padEnd(SCALE, "0"));
  return { v: m[1] === "-" ? -v : v, dp: frac.replace(/0+$/, "").length };
}

/** An attribute the standard requires. */
function required(node: XmlNode, name: string): Amount {
  const a = amount(node, name);
  if (!a) throw new Refused(`${node.name} has no ${name}`);
  return a;
}

const value = (node: XmlNode, name: string) => amount(node, name)?.v ?? 0n;
const add = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);

/** Half up, away from zero (DIN 1333), to `dp` decimals; still in units of 10^-SCALE. */
function round(v: bigint, dp: number): bigint {
  const step = 10n ** BigInt(SCALE - dp);
  const abs = v < 0n ? -v : v;
  const r = ((abs + step / 2n) / step) * step;
  return v < 0n ? -r : r;
}

function rappen(v: bigint): number {
  const n = Number(round(v, 2) / 10n ** BigInt(SCALE - 2));
  if (!Number.isSafeInteger(n)) throw new Refused("an amount is too large");
  return n;
}

/**
 * The printed total against the exact sum of its positions. The standard rounds after summing,
 * to 2 decimals (3 below 100 francs), so the sum is rounded to as many decimals as the total has.
 */
function sums(name: string, printed: Amount, positions: bigint): Check {
  const ok = round(positions, Math.max(2, printed.dp)) === printed.v;
  const expected = rappen(printed.v);
  return { name, expected, actual: ok ? expected : rappen(positions), unit: "money", ok, kind: "total" };
}

/**
 * Rounded expense lines may miss a total taken before rounding by half a step each: the step is
 * 5 Rappen if every line is a multiple of it, else 1 Rappen. Only this total has an allowance, and
 * it stays below 5 Rappen, so it cannot hide a line of that size.
 */
const FIVE_RAPPEN = { halfStep: 2.5, reason: "expense lines rounded to 5 Rappen, up to 2.5 Rappen each" };
const ONE_RAPPEN = { halfStep: 0.5, reason: "expense lines rounded to the Rappen, up to half a Rappen each" };
const RAPPEN = 10n ** BigInt(SCALE - 2);

function expenseTotal(printed: Amount, lines: bigint[]): Check {
  const positions = add(lines);
  const exact = { ...sums("expenses", printed, positions), actual: rappen(positions) };
  const count = lines.filter((v) => v !== 0n).length;
  if (!count) return exact;
  const { halfStep, reason } = lines.every((v) => v % (5n * RAPPEN) === 0n) ? FIVE_RAPPEN : ONE_RAPPEN;
  // Never 5 Rappen or more, also as the host sees it: between the two figures in whole Rappen.
  const max = Math.min(Math.ceil(count * halfStep), 4);
  const off = positions > printed.v ? positions - printed.v : printed.v - positions;
  const within = off * 10n <= BigInt(count * halfStep * 10) * RAPPEN && Math.abs(exact.expected - exact.actual) <= max;
  return { ...exact, ok: exact.ok || within, tolerance: { rappen: max, reason } };
}

const isoDay = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) && !Number.isNaN(Date.parse(s.slice(0, 10))) ? s.slice(0, 10) : undefined);
const flag = (n: XmlNode, name: string) => n.attrs[name] === "1" || n.attrs[name] === "true";
const units = (v: bigint) => Number(round(v, 6)) / 10 ** SCALE;
const francs = (r: number) => (r / 100).toFixed(2);

interface Income {
  value: bigint;
  a: bigint;
  aCanton: bigint;
  b: bigint;
  bCanton: bigint;
  wht: bigint;
}

const income = (parts: Partial<Income>[]): Income => ({
  value: add(parts.map((p) => p.value ?? 0n)),
  a: add(parts.map((p) => p.a ?? 0n)),
  aCanton: add(parts.map((p) => p.aCanton ?? p.a ?? 0n)),
  b: add(parts.map((p) => p.b ?? 0n)),
  bCanton: add(parts.map((p) => p.bCanton ?? p.b ?? 0n)),
  wht: add(parts.map((p) => p.wht ?? 0n)),
});

/** Totals of an element that carries totalTaxValue, gross revenues A and B and the withholding tax claim. */
function totals(node: XmlNode | undefined, what: string, sum: Income, canton: boolean): Check[] {
  if (!node) return [];
  const checks = [
    sums(`${what}: tax value`, required(node, "totalTaxValue"), sum.value),
    sums(`${what}: gross revenue A`, required(node, "totalGrossRevenueA"), sum.a),
    sums(`${what}: gross revenue B`, required(node, "totalGrossRevenueB"), sum.b),
    sums(`${what}: withholding tax claim`, required(node, "totalWithHoldingTaxClaim"), sum.wht),
  ];
  // A canton figure is given only when it differs from the federal one.
  if (canton)
    checks.push(
      sums(`${what}: gross revenue A, canton`, amount(node, "totalGrossRevenueACanton") ?? required(node, "totalGrossRevenueA"), sum.aCanton),
      sums(`${what}: gross revenue B, canton`, amount(node, "totalGrossRevenueBCanton") ?? required(node, "totalGrossRevenueB"), sum.bCanton),
    );
  return checks;
}

function bankAccount(n: XmlNode): Income {
  const payments = all(n, "payment").map((p) => ({ a: value(p, "grossRevenueA"), b: value(p, "grossRevenueB"), wht: value(p, "withHoldingTaxClaim") }));
  const tax = one(n, "taxValue");
  return income([{ value: tax ? required(tax, "value").v : 0n }, ...payments]);
}

/** One security. Retrocessions, lending compensation and negative IUP income are not part of revenue B. */
function security(n: XmlNode): Income {
  const payments = all(n, "payment").map((p) => {
    const excluded = flag(p, "retrocession") || flag(p, "securitiesLending");
    const bOf = (v: bigint | undefined) => (v === undefined ? undefined : excluded || (v < 0n && flag(p, "iup")) ? 0n : v);
    return {
      a: value(p, "grossRevenueA"),
      aCanton: amount(p, "grossRevenueACanton")?.v,
      b: bOf(value(p, "grossRevenueB")),
      bCanton: bOf(amount(p, "grossRevenueBCanton")?.v),
      wht: value(p, "withHoldingTaxClaim"),
    };
  });
  // Bullion and coins are "other assets" that the standard keeps out of the total tax value.
  const tax = n.attrs.securityCategory === "COINBULL" ? undefined : one(n, "taxValue");
  return income([{ value: tax ? value(tax, "value") : 0n }, ...payments]);
}

/** A number grouped in thousands by spaces. */
const GROUPED = /(?<![\d.'’])-?\d{1,3}(?: \d{3})+(?:\.\d{1,3})?(?![\d'’])/g;

/** An amount with every character spaced apart inside one text item, as some issuers typeset it. */
const LETTER_SPACED = /^(?:- )?\d(?: [\d'’])* \. \d \d$/;

/** The text layer, if there is one, must show the same totals as the XML. */
function printed(pdf: PdfText, taxValue: number, a: number, b: number): Check[] {
  if (pdf.words.reduce((n, w) => n + w.text.length, 0) < 20) return [];
  const shown = new Set<number>();
  for (const line of wordLines(pdf.words)) {
    // One text item may hold a whole sentence, and "13 456.80" may be grouped by spaces.
    const s = text(joinThousands(line.map((w) => (LETTER_SPACED.test(w.text) ? { ...w, text: w.text.replaceAll(" ", "") } : w))));
    for (const t of [...s.split(" "), ...(s.match(GROUPED) ?? [])]) {
      const m = /^(-?)(\d+)(?:\.(\d{1,3}))?$/.exec(t.replace(/['’\s]/g, "").replace(/\.[-–]+$/, ""));
      if (!m) continue;
      const thousandths = Number(m[2]) * 1000 + Number((m[3] ?? "").padEnd(3, "0"));
      shown.add((m[1] ? -1 : 1) * Math.floor((thousandths + 5) / 10));
    }
  }
  const has = (r: number) => r === 0 || shown.has(r);
  return [
    check("the PDF prints the total tax value", 1, has(taxValue) ? 1 : 0, "count"),
    check("the PDF prints the gross income", 1, has(a + b) || (has(a) && has(b)) ? 1 : 0, "count"),
  ];
}

function statement(root: XmlNode, pdf: PdfText): ParsedEvidence {
  if (root.name !== "taxStatement") throw new Refused("the XML is not a tax statement");
  if (root.ns !== NAMESPACE) throw new Refused(`unknown eCH-0196 namespace ${root.ns?.slice(0, 80) ?? "(none)"}`);
  const minor = root.attrs.minorVersion ?? "(none)";
  if (!MINOR_VERSIONS.has(minor)) throw new Refused(`unknown eCH-0196 minorVersion ${minor.slice(0, 10)}`);
  const canton = root.attrs.canton ?? "(none)";
  if (!CANTONS.has(canton)) throw new Refused(`unknown canton code ${canton.slice(0, 10)}`);
  const year = root.attrs.taxPeriod?.slice(0, 4) ?? "";
  const from = isoDay(root.attrs.periodFrom);
  const to = isoDay(root.attrs.periodTo);
  if (!/^\d{4}$/.test(year) || !from || !to || from > to) throw new Refused("the tax period is missing or invalid");

  const bankList = one(root, "listOfBankAccounts");
  const accounts = all(bankList, "bankAccount");
  const securitiesList = one(root, "listOfSecurities");
  const positions = all(securitiesList, "depot").flatMap((d) => {
    const depot = d.attrs.depotNumber?.trim();
    if (!depot) throw new Refused("a depot has no depotNumber");
    return all(d, "security").map((s) => ({ depot, s, sum: security(s) }));
  });
  const banks = accounts.map(bankAccount);
  const bankSum = income(banks);
  const securitySum = income(positions.map((p) => p.sum));
  const all_ = income([bankSum, securitySum]);

  const checks: Check[] = [
    ...totals(root, "statement", all_, true),
    ...totals(bankList, "bank accounts", bankSum, false),
    ...accounts.flatMap((a, i) => totals(a, `bank account ${i + 1}`, banks[i]!, false)),
    ...totals(securitiesList, "securities", securitySum, true),
  ];

  const liabilityList = one(root, "listOfLiabilities");
  const liabilities = all(liabilityList, "liabilityAccount").map((n) => {
    const tax = one(n, "taxValue");
    return { n, value: tax ? required(tax, "value").v : 0n, b: add(all(n, "payment").map((p) => value(p, "grossRevenueB"))) };
  });
  const debt = add(liabilities.map((l) => l.value));
  const debtInterest = add(liabilities.map((l) => l.b));
  for (const [node, what, v, b] of [
    ...(liabilityList ? [[liabilityList, "liabilities", debt, debtInterest] as const] : []),
    ...liabilities.map((l, i) => [l.n, `liability ${i + 1}`, l.value, l.b] as const),
  ])
    checks.push(sums(`${what}: tax value`, required(node, "totalTaxValue"), v), sums(`${what}: interest`, required(node, "totalGrossRevenueB"), b));
  const expenseList = one(root, "listOfExpenses");
  const expenseLines = all(expenseList, "expense").map((e) => required(e, "expenses").v);
  const totalExpenses = expenseList && required(expenseList, "totalExpenses");
  if (totalExpenses) checks.push(expenseTotal(totalExpenses, expenseLines));

  checks.push(...printed(pdf, rappen(all_.value), rappen(all_.a), rappen(all_.b)));

  // One holding per depot and ISIN, at the reference date; positions of one security are added up.
  const held = new Map<string, { depot: string; isin: string; name: string; currency: string; date: string; units: bigint; value: bigint; price?: bigint; mixed: boolean }>();
  const other: string[] = [];
  // Coins and bullion are in no total of the document, so nothing gates their value: listed only.
  const assets: string[] = [];
  for (const { depot, s } of positions) {
    const tax = one(s, "taxValue");
    const worth = tax && amount(tax, "value");
    if (!tax || !worth) continue; // sold, or the value is still undefined
    const name = (s.attrs.securityName ?? "").slice(0, 60);
    if (s.attrs.securityCategory === "COINBULL") {
      assets.push(`${name} ${francs(rappen(worth.v))}`);
      continue;
    }
    const isin = s.attrs.isin?.trim() ?? "";
    if (!/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin)) {
      other.push(`${name} ${francs(rappen(worth.v))}`);
      continue;
    }
    const date = isoDay(tax.attrs.referenceDate);
    if (!date) throw new Refused("a tax value has no reference date");
    const key = `${depot.replace(/[^0-9A-Za-z]/g, "")}|${isin}|${date}`;
    const price = amount(tax, "unitPrice")?.v;
    const h = held.get(key);
    if (h) {
      h.units += required(tax, "quantity").v;
      h.value += worth.v;
      h.mixed ||= h.price !== price;
    } else
      held.set(key, { depot, isin, name, date, currency: (tax.attrs.balanceCurrency ?? "CHF").slice(0, 3), units: required(tax, "quantity").v, value: worth.v, price, mixed: false });
  }
  const holdings: ParsedHolding[] = [...held.values()].map((h) => ({
    date: h.date,
    isin: h.isin,
    name: h.name,
    currency: h.price === undefined || h.mixed ? "CHF" : h.currency,
    units: units(h.units),
    // Without one stated price: CHF per unit.
    price: h.price !== undefined && !h.mixed ? units(h.price) : h.units ? Number((h.value * 1_000_000n) / h.units) / 1e6 : 0,
    value: rappen(h.value),
    account: h.depot,
  }));

  const reconciled = checks.every((c) => c.ok);
  return evidence("ech0196", checks, {
    date: to,
    taxStatement: true,
    holdings: reconciled ? holdings : [],
    fields: reconciled
      ? {
          taxYear: Number(year),
          canton,
          periodStart: from,
          periodEnd: to,
          totalTaxValue: rappen(all_.value),
          grossRevenueA: rappen(all_.a),
          grossRevenueACanton: rappen(all_.aCanton),
          grossRevenueB: rappen(all_.b),
          grossRevenueBCanton: rappen(all_.bCanton),
          withholdingTaxClaim: rappen(all_.wht),
          liabilities: rappen(debt),
          liabilityInterest: rappen(debtInterest),
          expenses: rappen(totalExpenses?.v ?? 0n),
          bankAccounts: accounts.map((a, i) => `${(a.attrs.iban ?? a.attrs.bankAccountNumber ?? "?").slice(0, 34)} ${francs(rappen(banks[i]!.value))}`).join("; "),
          positionsWithoutIsin: other.join("; "),
          otherAssets: assets.join("; "),
        }
      : {},
  });
}

/** A statement that cannot be read ends in review with the reason as its failed check. */
const refused = (why: string) => evidence("ech0196", [total(`e-tax statement: ${why}`, 1, 0, "count")]);

export function parseEch0196(pdf: PdfText): ParsedEvidence {
  const source = pdf.ech;
  if (!source) return refused("no XML found in the PDF");
  if ("error" in source) return refused(source.error);
  try {
    return statement(parseXml(source.xml), pdf);
  } catch (e) {
    // Malformed XML is an upload that needs a look, not a job to retry.
    return refused((e as Error).message.slice(0, 200));
  }
}

export const parser: Parser = {
  id: "ch.ech0196",
  kind: "ech0196",
  institution: "any (eCH-0196)",
  country: "CH",
  docType: "tax",
  // By content only, never by file name or issuer.
  detect: ({ pdf }) => (pdf?.ech && ("error" in pdf.ech || isTaxStatement(pdf.ech.xml)) ? { confidence: 0.9, reason: "eCH-0196 XML in the PDF" } : null),
  parse: (doc) => parseEch0196(doc.pdf!),
};
