import { isCurrency } from "../currency";
import { check, sum, total, type Check, type ParsedStatement, type ParsedTxn } from "./common";
import type { Parser } from "./contract";
import { all, decodeXml, one, parseXml, val, type XmlNode } from "./xml";

/**
 * "1234.5" / "1234.50" / "1234" → Rappen. Rejects a non-zero third decimal, signs, separators
 * and anything too large to be an exact integer.
 */
export function xmlRappen(s: string | undefined): number | undefined {
  const m = /^(\d{1,16})(?:\.(\d{1,2})0*)?$/.exec((s ?? "").trim());
  if (!m) return undefined;
  const v = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(v) ? v : undefined;
}

/** A real calendar date (`YYYY-MM-DD`, optionally followed by a time or zone), as `YYYY-MM-DD`; otherwise undefined. */
export function isoDate(s: string | undefined): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T+Z-])/.exec((s ?? "").trim());
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return y >= 1 && mo >= 1 && mo <= 12 && d >= 1 && d <= last ? m[0].slice(0, 10) : undefined;
}

/** Signed Rappen of an element holding `Amt Ccy=…` and `CdtDbtInd`. */
function amount(n: XmlNode) {
  const amt = one(n, "Amt");
  const v = xmlRappen(amt?.text);
  const ind = val(n, "CdtDbtInd");
  if (v === undefined || (ind !== "CRDT" && ind !== "DBIT")) return undefined;
  return { value: ind === "DBIT" ? -v : v, ccy: amt!.attrs.Ccy ?? "" };
}

/**
 * ISO 20022 camt.053 (bank-to-customer statement). Each `Stmt` becomes one
 * statement; a file may hold several. Each is gated by its own balances:
 * opening + booked entries must equal closing. Throws if the XML is not camt.053.
 */
export function parseCamt053(xml: string | Uint8Array): ParsedStatement[] {
  const stmts = all(parseXml(typeof xml === "string" ? xml : decodeXml(xml)), "BkToCstmrStmt", "Stmt");
  if (!stmts.length) throw new Error("Not a camt.053 document: no BkToCstmrStmt/Stmt");
  return stmts.map(statement);
}

function statement(st: XmlNode): ParsedStatement {
  // A date that is present but not a calendar date would abort the database insert; count it instead.
  let badDates = 0;
  const iso = (s: string | undefined) => {
    if (s === undefined || s === "") return undefined;
    const d = isoDate(s);
    if (!d) badDates++;
    return d;
  };
  const day = (n: XmlNode | undefined) => iso(val(n, "Dt") ?? val(n, "DtTm"));
  const balDay = (b: XmlNode | undefined) => iso(val(b, "Dt", "Dt") ?? val(b, "Dt", "DtTm"));
  const frTo = (k: string) => iso(val(one(st, "FrToDt"), k));
  const id = one(st, "Acct", "Id");
  const account = (val(id, "IBAN") ?? val(id, "Othr", "Id") ?? "").replace(/\s+/g, "");

  // Intermediate (`SubTp/Cd` INTM) balances belong to one page of a split statement, not its period.
  const bals = all(st, "Bal").filter((b) => val(b, "Tp", "SubTp", "Cd") !== "INTM");
  const bal = (code: string) => bals.find((b) => val(b, "Tp", "CdOrPrtry", "Cd") === code);
  const op = bal("OPBD") ?? bal("PRCD");
  const cl = bal("CLBD");
  const opening = op && amount(op);
  const closing = cl && amount(cl);

  // The account is in what its balances say; an entry in another currency fails a check below.
  const stated = closing?.ccy ?? opening?.ccy;
  const currency = isCurrency(stated) ? stated : "CHF";
  const txns: ParsedTxn[] = [];
  const ccys = new Set<string>();
  let unreadable = 0;
  for (const e of all(st, "Ntry")) {
    // Pending or information entries do not move the booked closing balance.
    // 001.08 nests the code (`Sts/Cd`); older versions put it directly in `Sts`. Empty text is absent.
    if ((val(e, "Sts", "Cd") || val(e, "Sts") || "BOOK") !== "BOOK") continue;
    // CdtDbtInd is already the direction of the reversal booking itself (a reversed debit is
    // CRDT), so RvslInd changes no sign; it is kept as a detail.
    const a = amount(e);
    const reversal = val(e, "RvslInd") === "true";
    const d = day(one(e, "BookgDt")) ?? day(one(e, "ValDt"));
    if (!a || !d) {
      unreadable++;
      continue;
    }
    ccys.add(a.ccy);
    const tx = all(e, "NtryDtls", "TxDtls");
    // The other party: the creditor of money out, the debtor of money in. A reversal may name
    // only the original payment's side, so the other side is the fallback.
    const party = (t: XmlNode | undefined) => {
      const name = (side: string) => val(t, "RltdPties", side, "Nm") ?? val(t, "RltdPties", side, "Pty", "Nm");
      return a.value < 0 ? (name("Cdtr") ?? name("Dbtr")) : (name("Dbtr") ?? name("Cdtr"));
    };
    const text = party(tx[0]) ?? val(e, "AddtlNtryInf") ?? val(tx[0], "RmtInf", "Ustrd") ?? "Booking";
    const details = [
      ...tx.flatMap((t) => [...all(t, "RmtInf", "Ustrd").map((u) => u.text.trim()), val(t, "RmtInf", "Strd", "CdtrRefInf", "Ref")]),
      val(e, "AddtlNtryInf"),
      reversal ? "Reversal" : undefined,
    ].filter((s): s is string => !!s && s !== text);
    txns.push({ date: d, valueDate: day(one(e, "ValDt")), amount: a.value, currency, text, details, boxes: [] });
  }

  const nb = val(one(st, "TxsSummry", "TtlNtries"), "NbOfNtries");
  const declared = nb !== undefined && /^\d+$/.test(nb) ? Number(nb) : undefined;
  // Every entry as the file states it (any status), for the file's own summary totals.
  const raw = all(st, "Ntry").map((e) => amount(e)?.value);
  // Read every date eagerly so a malformed one is counted even when another source wins.
  const [frm, to, opDay, clDay] = [frTo("FrDtTm"), frTo("ToDtTm"), balDay(op), balDay(cl)];
  const dates = txns.map((t) => t.date).sort();
  const checks: Check[] = [
    check("account found", 1, account ? 1 : 0, "count"),
    check("opening and closing balance found", 1, opening && closing ? 1 : 0, "count"),
    check("every booked entry readable", 0, unreadable, "count"),
    check("every date readable", 0, badDates, "count"),
    // The file's own entry count must be matched, and a non-empty statement must not parse to nothing.
    ...(declared === undefined ? [] : [check("entry count matches file", declared, all(st, "Ntry").length, "count"), check("entries parsed", declared > 0 ? 1 : 0, txns.length > 0 || declared === 0 ? 1 : 0, "count")]),
    // One account is one currency: a statement that mixes them, or names one outside the list, must not be summed.
    check("balances and entries share one supported currency (CHF, EUR, USD, GBP)", 1, isCurrency(stated) && [opening?.ccy, closing?.ccy, ...ccys].every((c) => c === undefined || c === stated) ? 1 : 0, "count"),
    ...summaryChecks(one(st, "TxsSummry"), raw),
  ];
  if (opening && closing) checks.push(total("opening + entries = closing", closing.value, opening.value + sum(txns.map((t) => t.amount)), "money"));

  return {
    kind: "account",
    account,
    // Absent means CHF, so franc statements read as before.
    ...(currency === "CHF" ? {} : { currency }),
    periodStart: frm ?? opDay ?? dates[0],
    periodEnd: to ?? clDay ?? dates.at(-1),
    ...(!frm && opDay ? { openingDated: true as const } : {}),
    opening: opening?.value ?? 0,
    closing: closing?.value ?? 0,
    txns,
    checks,
    reconciled: checks.every((c) => c.ok),
  };
}

/**
 * The file's own `TxsSummry` totals, where present: the count and sum per direction, the sum
 * of all entries and their net. Sums are of absolute amounts, over every entry in the file.
 */
function summaryChecks(summary: XmlNode | undefined, raw: (number | undefined)[]): Check[] {
  if (!summary) return [];
  if (raw.some((v) => v === undefined)) return [check("every entry readable for the file's totals", 1, 0, "count")];
  const vals = raw as number[];
  const cr = vals.filter((v) => v > 0);
  const dr = vals.filter((v) => v < 0).map((v) => -v);
  const out: Check[] = [];
  const declared = (name: string, s: string | undefined, actual: number, count = false) => {
    if (s === undefined) return;
    const v = count ? (/^\d{1,9}$/.test(s) ? Number(s) : undefined) : xmlRappen(s);
    out.push(v === undefined ? check(`${name}: readable`, 1, 0, "count") : check(name, v, actual, count ? "count" : "money"));
  };
  const ttl = one(summary, "TtlNtries");
  declared("sum of all entries matches file", val(ttl, "Sum"), sum(cr) + sum(dr));
  // 001.04+ nest the net as TtlNetNtry/Amt + CdtDbtInd; 001.02 has TtlNetNtryAmt and CdtDbtInd beside it.
  const net = one(ttl, "TtlNetNtry");
  const netAmt = net ? val(net, "Amt") : val(ttl, "TtlNetNtryAmt");
  const netInd = net ? val(net, "CdtDbtInd") : val(ttl, "CdtDbtInd");
  if (netAmt !== undefined) {
    const v = xmlRappen(netAmt);
    if (v === undefined || (netInd !== "CRDT" && netInd !== "DBIT")) out.push(check("net of entries matches file: readable", 1, 0, "count"));
    else out.push(check("net of entries matches file", netInd === "DBIT" ? -v : v, sum(cr) - sum(dr), "money"));
  }
  declared("credit entry count matches file", val(summary, "TtlCdtNtries", "NbOfNtries"), cr.length, true);
  declared("credit sum matches file", val(summary, "TtlCdtNtries", "Sum"), sum(cr));
  declared("debit entry count matches file", val(summary, "TtlDbtNtries", "NbOfNtries"), dr.length, true);
  declared("debit sum matches file", val(summary, "TtlDbtNtries", "Sum"), sum(dr));
  return out;
}

export const parser: Parser<ParsedStatement[]> = {
  id: "camt053",
  kind: "camt053",
  input: "text",
  institution: "ISO 20022",
  country: "CH",
  docType: "statement",
  detect: ({ data }) => {
    if (data === undefined) return null;
    const head = typeof data === "string" ? data.slice(0, 65536) : decodeXml(data.subarray(0, 65536), false);
    return /camt\.053/.test(head) ? { confidence: 0.9, reason: "camt.053 namespace" } : null;
  },
  parse: ({ data }) => parseCamt053(data ?? ""),
};
