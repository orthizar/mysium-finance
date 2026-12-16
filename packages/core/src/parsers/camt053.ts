import { check, sum, type Check, type ParsedStatement, type ParsedTxn } from "./common";
import { all, one, parseXml, val, type XmlNode } from "./xml";

/** "1234.5" / "1234.50" / "1234" → Rappen. Rejects more than two decimals, signs and separators. */
export function xmlRappen(s: string | undefined): number | undefined {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec((s ?? "").trim());
  return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || 0) : undefined;
}

const day = (n: XmlNode | undefined) => (val(n, "Dt") ?? val(n, "DtTm"))?.slice(0, 10);
const balDay = (b: XmlNode | undefined) => (val(b, "Dt", "Dt") ?? val(b, "Dt", "DtTm"))?.slice(0, 10);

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
export function parseCamt053(xml: string): ParsedStatement[] {
  const stmts = all(parseXml(xml), "BkToCstmrStmt", "Stmt");
  if (!stmts.length) throw new Error("Not a camt.053 document: no BkToCstmrStmt/Stmt");
  return stmts.map(statement);
}

function statement(st: XmlNode): ParsedStatement {
  const id = one(st, "Acct", "Id");
  const account = (val(id, "IBAN") ?? val(id, "Othr", "Id") ?? "").replace(/\s+/g, "");

  const bal = (codes: string[]) => all(st, "Bal").find((b) => codes.includes(val(b, "Tp", "CdOrPrtry", "Cd") ?? ""));
  const op = bal(["OPBD", "PRCD"]);
  const cl = bal(["CLBD"]);
  const opening = op && amount(op);
  const closing = cl && amount(cl);

  const txns: ParsedTxn[] = [];
  const ccys = new Set<string>();
  let unreadable = 0;
  for (const e of all(st, "Ntry")) {
    // Pending or information entries do not move the booked closing balance.
    // 001.08 nests the code (`Sts/Cd`); older versions put it directly in `Sts`. Empty text is absent.
    if ((val(e, "Sts", "Cd") || val(e, "Sts") || "BOOK") !== "BOOK") continue;
    const a0 = amount(e);
    // A reversal undoes the booking: a reversed debit is a credit effect and vice versa.
    const a = a0 && (val(e, "RvslInd") === "true" ? { ...a0, value: -a0.value } : a0);
    const d = day(one(e, "BookgDt")) ?? day(one(e, "ValDt"));
    if (!a || !d) {
      unreadable++;
      continue;
    }
    ccys.add(a.ccy);
    const tx = all(e, "NtryDtls", "TxDtls");
    const party = (t: XmlNode | undefined) => {
      const side = a.value < 0 ? "Cdtr" : "Dbtr";
      return val(t, "RltdPties", side, "Nm") ?? val(t, "RltdPties", side, "Pty", "Nm");
    };
    const text = party(tx[0]) ?? val(e, "AddtlNtryInf") ?? val(tx[0], "RmtInf", "Ustrd") ?? "Booking";
    const details = [
      ...tx.flatMap((t) => [...all(t, "RmtInf", "Ustrd").map((u) => u.text.trim()), val(t, "RmtInf", "Strd", "CdtrRefInf", "Ref")]),
      val(e, "AddtlNtryInf"),
    ].filter((s): s is string => !!s && s !== text);
    txns.push({ date: d, valueDate: day(one(e, "ValDt")), amount: a.value, currency: "CHF", text, details, boxes: [] });
  }

  const nb = val(one(st, "TxsSummry", "TtlNtries"), "NbOfNtries");
  const declared = nb !== undefined && /^\d+$/.test(nb) ? Number(nb) : undefined;
  const checks: Check[] = [
    check("account found", 1, account ? 1 : 0),
    check("opening and closing balance found", 1, opening && closing ? 1 : 0),
    check("every booked entry readable", 0, unreadable),
    // The file's own entry count must be matched, and a non-empty statement must not parse to nothing.
    ...(declared === undefined ? [] : [check("entry count matches file", declared, all(st, "Ntry").length), check("entries parsed", declared > 0 ? 1 : 0, txns.length > 0 || declared === 0 ? 1 : 0)]),
    // The model holds CHF only; a foreign-currency account must not be summed as francs.
    check("all amounts in CHF", 1, [opening?.ccy, closing?.ccy, ...ccys].every((c) => c === "CHF") ? 1 : 0),
  ];
  if (opening && closing) checks.push(check("opening + entries = closing", closing.value, opening.value + sum(txns.map((t) => t.amount))));

  const dates = txns.map((t) => t.date).sort();
  return {
    kind: "account",
    account,
    periodStart: val(one(st, "FrToDt"), "FrDtTm")?.slice(0, 10) ?? balDay(op) ?? dates[0],
    periodEnd: val(one(st, "FrToDt"), "ToDtTm")?.slice(0, 10) ?? balDay(cl) ?? dates.at(-1),
    opening: opening?.value ?? 0,
    closing: closing?.value ?? 0,
    txns,
    checks,
    reconciled: checks.every((c) => c.ok),
  };
}
