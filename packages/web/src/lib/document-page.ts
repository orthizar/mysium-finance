/** The document page's pure parts. */
import { day, money } from "./format";

export type Fields = Record<string, string | number>;

interface Box {
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The fields of the certificates, fund documents, benefit statements and statements of interest, in words. Unknown names are shown as they are. */
const LABEL: Record<string, string> = {
  periodStart: "Period from",
  periodEnd: "Period to",
  salary: "Salary (1)",
  benefits: "Fringe benefits (2)",
  irregular: "Irregular pay (3)",
  capital: "Capital payments (4)",
  participations: "Participations (5)",
  boardFees: "Board fees (6)",
  other: "Other pay (7)",
  gross: "Gross (8)",
  social: "Social contributions (9)",
  pension: "Pension, regular (10.1)",
  pensionBuyIn: "Pension buy-in (10.2)",
  net: "Net (11)",
  withholdingTax: "Withholding tax (12)",
  taxYear: "Tax year",
  provider: "Provider",
  contributions: "Pillar 3a contributions",
  canton: "Canton",
  totalTaxValue: "Total tax value",
  grossRevenueA: "Revenue with withholding tax (A)",
  grossRevenueACanton: "Revenue A, canton",
  grossRevenueB: "Revenue without withholding tax (B)",
  grossRevenueBCanton: "Revenue B, canton",
  withholdingTaxClaim: "Withholding tax to reclaim",
  liabilities: "Liabilities",
  liabilityInterest: "Interest on liabilities",
  expenses: "Expenses",
  bankAccounts: "Bank accounts",
  positionsWithoutIsin: "Positions without ISIN",
  otherAssets: "Other assets",
  year: "Tax year",
  title: "Document title",
  payments: "Payments",
  recipient: "First recipient",
  total: "Total",
  fee: "Fee",
  fees: "Fees",
  rate: "Interest rate",
  interest: "Interest",
  balance: "Balance",
  grossInterest: "Gross interest",
  debitInterest: "Debit interest",
  netInterest: "Net interest",
  tiers: "Billing",
  claims: "Claims",
  treatmentFrom: "Treatment from",
  treatmentTo: "Treatment to",
  billed: "Billed",
  insurerShare: "Insurer's share",
  patientShare: "Your share",
  franchise: "Franchise (deductible)",
  coPay: "Co-pay (Selbstbehalt)",
  notCovered: "Not covered",
  paidToYou: "Paid to you",
  youOwe: "You owe the insurer",
  costShareYear: "Cost share year",
  franchiseUsed: "Franchise used so far",
  franchiseMax: "Franchise per year",
  coPayUsed: "Co-pay used so far",
  coPayMax: "Co-pay maximum per year",
  taxWithheld: "Withholding tax",
  grossRevenue: "Gross dividends",
  netRevenue: "Net dividends",
  liquidity: "Cash",
  openingValue: "Value at the start",
  rows: "Rows in the export",
  buys: "Buys",
  sells: "Sells",
  sends: "Coins sent out",
  stakes: "Staking moves",
  rewards: "Rewards (not valued)",
  fundings: "Dollar payments into Revolut X",
  foreignTrades: "Trades priced in dollars",
  setAside: "Rows not imported",
  holdings: "Coins held",
};

/** Numbers that are not money, and how they are written. */
const NOT_MONEY: Record<string, (v: number) => string> = {
  taxYear: String,
  year: String,
  payments: String,
  claims: String,
  rows: String,
  buys: String,
  sells: String,
  sends: String,
  stakes: String,
  rewards: String,
  fundings: String,
  foreignTrades: String,
  setAside: String,
  holdings: String,
  costShareYear: String,
  rate: (v) => `${v} %`,
};

const TIERS: Record<string, string> = {
  garant: "Tiers garant: reimbursed to you",
  payant: "Tiers payant: paid to the provider",
  mixed: "Tiers garant and payant",
};

/** What was read from a certificate. Money arrives as integer Rappen; a year, a count and a rate do not. */
export function fieldItems(fields: Fields, boxes: { label: string; box: Box }[]) {
  return Object.entries(fields)
    // Zero says nothing, except how much of the franchise or co-pay is used up.
    .filter(([k, v]) => v !== "" && (v !== 0 || k === "franchiseUsed" || k === "coPayUsed"))
    .map(([key, v]) => {
      const plain = NOT_MONEY[key];
      // Per coin and per row, named in the key.
      const [group, of] = key.split(":");
      if (of) return { id: key, title: group === "reward" ? `Rewards in ${of}` : "Row not imported", value: "", sub: String(v), boxes: [] };
      if (key === "tiers") return { id: key, title: LABEL[key]!, value: "", sub: TIERS[String(v)] ?? String(v), boxes: [] };
      const text = typeof v === "string" || plain !== undefined;
      const shown = typeof v === "string" ? (/^\d{4}-\d{2}-\d{2}$/.test(v) ? day(v) : v) : plain?.(v);
      return {
        id: key,
        title: LABEL[key] ?? key,
        value: text ? "" : money(v),
        sub: text ? shown : undefined,
        boxes: boxes.filter((b) => b.label === key).map((b) => b.box),
      };
    });
}

export function countingNote({ kind, archived, evidence, booked }: { kind: string; archived: boolean; evidence: boolean; booked: number }): string {
  if (archived) return "Kept as a document. It has no bookings and nothing from it is counted.";
  if (kind === "receipt") return "A receipt is evidence for a booking on a statement, never a new booking. Applying a split only divides that booking's spending.";
  if (evidence) return "Evidence only. The money is counted where it appears on an account statement, never a second time here.";
  if (booked) return "These bookings count once. Another document that shows one of them is evidence, not a new booking.";
  return "Nothing from this document is counted as a booking.";
}

/** Money checks stored before checks had a unit, that are not marked as a total. */
const MONEY_FIELD = /^(opening \+ bookings = closing|(sum of all entries|net of entries|credit sum|debit sum) matches file|Ziffer \d+ subtotal = its lines|certificate \d+ repeats (gross|net) \(\d+\))$/;

/**
 * The currency a check's figures are in. A document with several sections or statements names it in
 * the check ("EUR: …", "statement 2 (… EUR, …): …"); else it is the one the document is shown in.
 */
export function checkCurrency(name: string, shown?: string): string | undefined {
  const section = /^(CHF|EUR|USD|GBP): /.exec(name)?.[1];
  if (section) return section;
  // A statement's label names its currency only when it is not francs.
  const statement = /^statement \d+ \([^,]*?(?: (EUR|USD|GBP))?, /.exec(name);
  return statement ? (statement[1] ?? "CHF") : shown;
}

/** A failed check's figure, by its unit. A check stored without one (until the document is read again) is judged by kind and name. */
export function checkFigure(c: { name: string; expected: number; actual: number; unit?: "money" | "count"; kind?: "total" | "field" }, v: number, currency?: string): string {
  if (c.unit) return c.unit === "money" ? money(v, false, currency) : String(v);
  const flag = [c.expected, c.actual].every((x) => x === 0 || x === 1);
  return (c.kind === "total" && !flag) || MONEY_FIELD.test(c.name) ? money(v, false, currency) : String(v);
}
