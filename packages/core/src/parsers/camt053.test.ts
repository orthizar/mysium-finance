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

test("pending entries are ignored; foreign currency and missing balances fail", () => {
  const pend = stmt("CH9300762011623852957", bal("OPBD", "10.00", "CRDT", "2025-01-01"), bal("CLBD", "10.00", "CRDT", "2025-01-31"), [
    ntry("5.00", "DBIT", "2025-01-05", "Pizzeria Roma", "", "PDNG"),
  ]);
  expect(parseCamt053(doc(pend))[0]!.reconciled).toBe(true);
  const eur = stmt("CH9300762011623852957", bal("OPBD", "10.00", "CRDT", "2025-01-01", "EUR"), bal("CLBD", "10.00", "CRDT", "2025-01-31", "EUR"), []);
  expect(parseCamt053(doc(eur))[0]!.reconciled).toBe(false);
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

test("a reversed debit is a credit effect", () => {
  const e = ntry("10.00", "DBIT", "2025-01-05", "Muster AG").replace("<Sts>", "<RvslInd>true</RvslInd><Sts>");
  const s = stmt("CH9300762011623852957", bal("OPBD", "0.00", "CRDT", "2025-01-01"), bal("CLBD", "10.00", "CRDT", "2025-01-31"), [e]);
  const [r] = parseCamt053(doc(s));
  expect(r!.txns[0]!.amount).toBe(1000);
  expect(r!.reconciled).toBe(true);
});
