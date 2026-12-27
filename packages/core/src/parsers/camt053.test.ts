import { expect, test } from "bun:test";
import { parseCamt053, xmlRappen } from "./camt053";

const NS = "urn:iso:std:iso:20022:tech:xsd:camt.053.001.08";
const bal = (cd: string, amt: string, ind: string, dt: string, ccy = "CHF") =>
  `<Bal><Tp><CdOrPrtry><Cd>${cd}</Cd></CdOrPrtry></Tp><Amt Ccy="${ccy}">${amt}</Amt><CdtDbtInd>${ind}</CdtDbtInd><Dt><Dt>${dt}</Dt></Dt></Bal>`;
const ntry = (amt: string, ind: string, dt: string, name: string, extra = "", sts = "BOOK") => {
  const side = ind === "DBIT" ? "Cdtr" : "Dbtr";
  return `<Ntry><Amt Ccy="CHF">${amt}</Amt><CdtDbtInd>${ind}</CdtDbtInd><Sts>${sts}</Sts><BookgDt><Dt>${dt}</Dt></BookgDt><ValDt><Dt>${dt}</Dt></ValDt>
   <NtryDtls><TxDtls><RltdPties><${side}><Nm>${name}</Nm></${side}></RltdPties><RmtInf><Ustrd>${extra}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
};
const stmt = (iban: string, open: string, close: string, entries: string[]) =>
  `<Stmt><Id>S1</Id><Acct><Id><IBAN>${iban}</IBAN></Id></Acct>${open}${entries.join("")}${close}</Stmt>`;
const doc = (...stmts: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="${NS}"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId></GrpHdr>${stmts.join("")}</BkToCstmrStmt></Document>`;

const ok = stmt("CH9300762011623852957", bal("OPBD", "1000.00", "CRDT", "2025-01-01"), bal("CLBD", "805.25", "CRDT", "2025-01-31"), [
  ntry("2000.00", "CRDT", "2025-01-25", "Muster AG", "Lohn Januar"),
  ntry("42.75", "DBIT", "2025-01-10", "Pizzeria Roma", "Karte &amp; Co"),
  ntry("2152.00", "DBIT", "2025-01-15", "Muster Anna", "Miete"),
]);

test("xmlRappen is exact and strict", () => {
  expect(xmlRappen("1234.50")).toBe(123450);
  expect(xmlRappen("0.1")).toBe(10);
  expect(xmlRappen("7")).toBe(700);
  expect(xmlRappen("1.005")).toBeUndefined();
  expect(xmlRappen("-1.00")).toBeUndefined();
});

test("a statement reconciles opening + entries = closing", () => {
  const [s] = parseCamt053(doc(ok));
  expect(s!.reconciled).toBe(true);
  expect(s!.account).toBe("CH9300762011623852957");
  expect([s!.opening, s!.closing]).toEqual([100000, 80525]);
  expect(s!.txns.map((t) => t.amount)).toEqual([200000, -4275, -215200]);
  expect(s!.txns[1]).toMatchObject({ text: "Pizzeria Roma", date: "2025-01-10" });
  expect(s!.txns[1]!.details).toEqual(["Karte & Co"]);
  expect(s!.periodEnd).toBe("2025-01-31");
});

test("a wrong closing balance does not reconcile", () => {
  const bad = stmt("CH9300762011623852957", bal("OPBD", "1000.00", "CRDT", "2025-01-01"), bal("CLBD", "805.26", "CRDT", "2025-01-31"), [
    ntry("2000.00", "CRDT", "2025-01-25", "Muster AG"),
    ntry("42.75", "DBIT", "2025-01-10", "Pizzeria Roma"),
    ntry("2152.00", "DBIT", "2025-01-15", "Muster Anna"),
  ]);
  const [s] = parseCamt053(doc(bad));
  expect(s!.reconciled).toBe(false);
  expect(s!.checks.find((c) => !c.ok)?.name).toBe("opening + entries = closing");
});

test("several statements per file are gated independently", () => {
  const second = stmt("CH5604835012345678009", bal("OPBD", "50.00", "DBIT", "2025-02-01"), bal("CLBD", "30.00", "DBIT", "2025-02-28"), [
    ntry("20.00", "CRDT", "2025-02-10", "Muster Anna"),
  ]);
  const broken = stmt("CH5604835012345678009", bal("OPBD", "0.00", "CRDT", "2025-03-01"), bal("CLBD", "9.00", "CRDT", "2025-03-31"), []);
  const r = parseCamt053(doc(ok, second, broken));
  expect(r.map((s) => s.reconciled)).toEqual([true, true, false]);
  expect([r[1]!.opening, r[1]!.closing]).toEqual([-5000, -3000]);
});

test("pending entries are ignored; missing balances fail", () => {
  const pend = stmt("CH9300762011623852957", bal("OPBD", "10.00", "CRDT", "2025-01-01"), bal("CLBD", "10.00", "CRDT", "2025-01-31"), [
    ntry("5.00", "DBIT", "2025-01-05", "Pizzeria Roma", "", "PDNG"),
  ]);
  expect(parseCamt053(doc(pend))[0]!.reconciled).toBe(true);
  const none = stmt("CH9300762011623852957", "", "", []);
  expect(parseCamt053(doc(none))[0]!.reconciled).toBe(false);
});

test("rejects non-camt input and DTDs", () => {
  expect(() => parseCamt053("<Document><Other/></Document>")).toThrow();
  expect(() => parseCamt053('<!DOCTYPE x [<!ENTITY a "b">]><Document/>')).toThrow();
});

test("camt.053.001.08 nests the status as Sts/Cd", () => {
  const e = ntry("10.00", "CRDT", "2025-01-05", "Muster AG").replace("<Sts>BOOK</Sts>", "<Sts><Cd>BOOK</Cd></Sts>");
  const s = stmt("CH9300762011623852957", bal("OPBD", "0.00", "CRDT", "2025-01-01"), bal("CLBD", "10.00", "CRDT", "2025-01-31"), [e]);
  const [r] = parseCamt053(doc(s));
  expect(r!.txns.length).toBe(1);
  expect(r!.reconciled).toBe(true);
});

test("a statement declaring entries but parsing none fails", () => {
  const e = ntry("10.00", "CRDT", "2025-01-05", "Muster AG", "", "PDNG");
  const s = stmt("CH9300762011623852957", bal("OPBD", "0.00", "CRDT", "2025-01-01"), bal("CLBD", "0.00", "CRDT", "2025-01-31"), [e]).replace(
    "<Id>S1</Id>",
    "<Id>S1</Id><TxsSummry><TtlNtries><NbOfNtries>1</NbOfNtries></TtlNtries></TxsSummry>",
  );
  expect(parseCamt053(doc(s))[0]!.reconciled).toBe(false);
});

test("a reversal keeps the sign of its own CdtDbtInd and is marked as such", () => {
  // A reversed debit is booked as CRDT: the indicator is already the reversal's direction.
  const e = ntry("10.00", "CRDT", "2025-01-05", "Muster AG").replace("<Sts>", "<RvslInd>true</RvslInd><Sts>");
  const s = stmt("CH9300762011623852957", bal("OPBD", "0.00", "CRDT", "2025-01-01"), bal("CLBD", "10.00", "CRDT", "2025-01-31"), [e]);
  const [r] = parseCamt053(doc(s));
  expect(r!.txns[0]!.amount).toBe(1000);
  expect(r!.txns[0]!.details).toContain("Reversal");
  expect(r!.reconciled).toBe(true);
  // The same entry as DBIT is money out, reversal or not; a closing of +10 then fails.
  const [d] = parseCamt053(doc(s.replace("<CdtDbtInd>CRDT</CdtDbtInd><RvslInd>", "<CdtDbtInd>DBIT</CdtDbtInd><RvslInd>")));
  expect(d!.txns[0]!.amount).toBe(-1000);
  expect(d!.reconciled).toBe(false);
});

const summary = (inner: string) => (s: string) => s.replace("<Id>S1</Id>", `<Id>S1</Id><TxsSummry>${inner}</TxsSummry>`);

test("the file's own summary totals gate the statement", () => {
  // ok: credits 2000.00 (1), debits 42.75 + 2152.00 = 2194.75 (2), net -194.75.
  const good = summary(
    "<TtlNtries><NbOfNtries>3</NbOfNtries><Sum>4194.75</Sum><TtlNetNtry><Amt>194.75</Amt><CdtDbtInd>DBIT</CdtDbtInd></TtlNetNtry></TtlNtries>" +
      "<TtlCdtNtries><NbOfNtries>1</NbOfNtries><Sum>2000</Sum></TtlCdtNtries><TtlDbtNtries><NbOfNtries>2</NbOfNtries><Sum>2194.75</Sum></TtlDbtNtries>",
  );
  const [r] = parseCamt053(doc(good(ok)));
  expect(r!.reconciled).toBe(true);
  expect(r!.checks.map((c) => c.name)).toEqual(
    expect.arrayContaining(["sum of all entries matches file", "net of entries matches file", "credit sum matches file", "debit entry count matches file"]),
  );
  const cases = [
    "<TtlNtries><Sum>4194.70</Sum></TtlNtries>",
    "<TtlNtries><TtlNetNtry><Amt>194.75</Amt><CdtDbtInd>CRDT</CdtDbtInd></TtlNetNtry></TtlNtries>",
    "<TtlNtries><TtlNetNtryAmt>194.70</TtlNetNtryAmt><CdtDbtInd>DBIT</CdtDbtInd></TtlNtries>",
    "<TtlCdtNtries><NbOfNtries>2</NbOfNtries></TtlCdtNtries>",
    "<TtlDbtNtries><Sum>2194.76</Sum></TtlDbtNtries>",
    "<TtlDbtNtries><Sum>-1</Sum></TtlDbtNtries>",
  ];
  for (const c of cases) expect(parseCamt053(doc(summary(c)(ok)))[0]!.reconciled).toBe(false);
});

test("OPBD wins over PRCD whatever the order, and intermediate balances are ignored", () => {
  const intm = (cd: string, amt: string) =>
    bal(cd, amt, "CRDT", "2025-01-15").replace("</CdOrPrtry>", "</CdOrPrtry><SubTp><Cd>INTM</Cd></SubTp>");
  const s = stmt(
    "CH9300762011623852957",
    bal("PRCD", "999.00", "CRDT", "2024-12-31") + intm("OPBD", "500.00") + bal("OPBD", "0.00", "CRDT", "2025-01-01"),
    intm("CLBD", "1.00") + bal("CLBD", "10.00", "CRDT", "2025-01-31"),
    [ntry("10.00", "CRDT", "2025-01-05", "Muster AG")],
  );
  const [r] = parseCamt053(doc(s));
  expect([r!.opening, r!.closing]).toEqual([0, 1000]);
  expect(r!.reconciled).toBe(true);
  // Only intermediate balances: no opening or closing, so no bookings.
  const only = stmt("CH9300762011623852957", intm("OPBD", "0.00"), intm("CLBD", "10.00"), [ntry("10.00", "CRDT", "2025-01-05", "Muster AG")]);
  expect(parseCamt053(doc(only))[0]!.reconciled).toBe(false);
});

test("xmlRappen refuses amounts beyond exact integers and accepts trailing zeros", () => {
  expect(xmlRappen("1.500")).toBe(150);
  expect(xmlRappen("90071992547409.91")).toBe(9007199254740991);
  expect(xmlRappen("90071992547409.92")).toBeUndefined();
  expect(xmlRappen("99999999999999999")).toBeUndefined();
});

test("reads bytes in UTF-16 and in a declared ISO-8859-1", () => {
  const xml = doc(ok).replace("Pizzeria Roma", "Café Zürich");
  const le = new Uint8Array(2 + xml.length * 2);
  le.set([0xff, 0xfe]);
  for (let i = 0; i < xml.length; i++) le.set([xml.charCodeAt(i) & 0xff, xml.charCodeAt(i) >> 8], 2 + i * 2);
  expect(parseCamt053(le)[0]!.txns[1]!.text).toBe("Café Zürich");
  const latin = xml.replace('encoding="UTF-8"', 'encoding="ISO-8859-1"');
  const [r] = parseCamt053(Uint8Array.from(latin, (c) => c.charCodeAt(0)));
  expect(r!.txns[1]!.text).toBe("Café Zürich");
  expect(r!.reconciled).toBe(true);
});

test("a DTD cannot be smuggled in by case, a leading BOM or encoding", () => {
  const dtd = '<!DOCTYPE d [<!ENTITY x "y">]>';
  expect(() => parseCamt053(`<?xml version="1.0"?>${dtd}<Document/>`)).toThrow(/DTD/);
  expect(() => parseCamt053(`<!doctype d><Document/>`)).toThrow(/DTD/);
  expect(() => parseCamt053(`<Document>${"<!ENTITY a 'b'>"}</Document>`)).toThrow();
  // Not recognised as markup at all: refused rather than skipped.
  expect(() => parseCamt053(`<Document><! DOCTYPE d></Document>`)).toThrow();
  expect(() => parseCamt053(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(`${dtd}<Document/>`)]))).toThrow(/DTD/);
});

test("declared entities are never expanded", () => {
  // Undeclared named entities stay literal text; only the five XML ones and character references decode.
  const e = ntry("10.00", "CRDT", "2025-01-05", "Muster &lol; AG &#65;");
  const [s] = parseCamt053(doc(stmt("CH9300762011623852957", bal("OPBD", "0.00", "CRDT", "2025-01-01"), bal("CLBD", "10.00", "CRDT", "2025-01-31"), [e])));
  expect(s!.txns[0]!.text).toBe("Muster &lol; AG A");
});

test("an invalid character reference is a clean parse error", () => {
  for (const ref of ["&#1114112;", "&#xFFFFFF;", "&#9999999;", "&#0;", "&#1;", "&#x8;", "&#xD800;", "&#xDFFF;", "&#xFFFE;"]) {
    const e = () => parseCamt053(doc(stmt("CH9300762011623852957", bal("OPBD", "0.00", "CRDT", "2025-01-01"), bal("CLBD", "0.00", "CRDT", "2025-01-31"), [ntry("1.00", "CRDT", "2025-01-02", `Muster ${ref}`)])));
    expect(e).toThrow(/Invalid XML character reference/);
    expect(e).not.toThrow(RangeError);
  }
});

test("a date that is not a calendar date fails closed through a named check", () => {
  const withDate = (dt: string) =>
    parseCamt053(doc(stmt("CH9300762011623852957", bal("OPBD", "0.00", "CRDT", "2025-01-01"), bal("CLBD", "1.00", "CRDT", "2025-01-31"), [ntry("1.00", "CRDT", dt, "Muster AG")])))[0]!;
  const good = withDate("2025-01-15");
  expect(good.reconciled).toBe(true);
  expect(good.checks.find((c) => c.name === "every date readable")!.ok).toBe(true);
  for (const bad of ["garbage", "2024-02-30", "2025-13-01", "2025-00-10", "2025-01-310", "2025-1-5"]) {
    const s = withDate(bad);
    expect(s.reconciled).toBe(false);
    expect(s.checks.filter((c) => !c.ok).map((c) => c.name)).toContain("every date readable");
  }
  // Leap day is real; a time suffix on a valid date is accepted.
  expect(withDate("2024-02-29").txns[0]!.date).toBe("2024-02-29");
  expect(withDate("2025-01-15T10:00:00+01:00").txns[0]!.date).toBe("2025-01-15");
  // A bad balance date or period bound is caught even when another source would supply the period.
  const badBal = parseCamt053(doc(stmt("CH9300762011623852957", bal("OPBD", "0.00", "CRDT", "2025-02-30"), bal("CLBD", "0.00", "CRDT", "2025-01-31"), [])))[0]!;
  expect(badBal.reconciled).toBe(false);
  const badPeriod = parseCamt053(doc(stmt("CH9300762011623852957", bal("OPBD", "0.00", "CRDT", "2025-01-01"), bal("CLBD", "0.00", "CRDT", "2025-01-31"), []).replace("<Id>S1</Id>", "<Id>S1</Id><FrToDt><FrDtTm>2025-01-01T00:00:00</FrDtTm><ToDtTm>nope</ToDtTm></FrToDt>")))[0]!;
  expect(badPeriod.reconciled).toBe(false);
});

test("every check says whether its figures are money or a count", () => {
  const units = new Map(parseCamt053(doc(ok))[0]!.checks.map((c) => [c.name, c.unit]));
  expect(units.get("opening + entries = closing")).toBe("money");
  expect(units.get("account found")).toBe("count");
  expect(units.get("every date readable")).toBe("count");
});

const inCurrency = (xml: string, ccy: string) => xml.replaceAll('Ccy="CHF"', `Ccy="${ccy}"`);

test.each(["EUR", "USD", "GBP"] as const)("a %s statement reconciles in its own currency", (ccy) => {
  const [s] = parseCamt053(inCurrency(doc(ok), ccy));
  expect(s!.reconciled).toBe(true);
  expect(s!.currency).toBe(ccy);
  expect(s!.txns.map((t) => t.currency)).toEqual([ccy, ccy, ccy]);
  expect([s!.opening, s!.closing]).toEqual([100000, 80525]);
});

test("a currency outside the list, or two in one statement, does not reconcile", () => {
  const unsupported = parseCamt053(inCurrency(doc(ok), "JPY"))[0]!;
  const entries = parseCamt053(doc(ok).replace('<Ntry><Amt Ccy="CHF">', '<Ntry><Amt Ccy="EUR">'))[0]!;
  const balances = parseCamt053(doc(ok).replace('<Amt Ccy="CHF">', '<Amt Ccy="EUR">'))[0]!;
  for (const s of [unsupported, entries, balances]) {
    expect(s.reconciled).toBe(false);
    expect(s.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(["balances and entries share one supported currency (CHF, EUR, USD, GBP)"]);
  }
});
