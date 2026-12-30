/**
 * A Revolut crypto export names no holder, the PDF statement's depot does ("Revolut Crypto <holder>").
 * Both may show the same coins, so they are never added up. With one such depot the export is
 * read as that depot, the newer of the two counting and the bank's statement on the same day. With
 * several holders nobody can say whose the export is: it is not counted.
 */
import { depotId } from "./fee-key";

interface Row {
  account: string | null;
  asOf: string;
  source: string;
}

interface Statement {
  account: string | null;
  asOf: string;
}

const EXPORT = "RevolutCrypto";

export function mergeCryptoExport<R extends Row, S extends Statement>(rows: R[], statements: S[]): { rows: R[]; statements: Statement[] } {
  const holder = (a: string | null) => !!a && depotId(a).startsWith(EXPORT) && depotId(a) !== EXPORT;
  const exported = (a: string | null) => !!a && depotId(a) === EXPORT;
  const pdf = [...rows, ...statements].filter((r) => holder(r.account));
  const depots = new Map(pdf.map((r) => [depotId(r.account!), r.account!]));
  if (!depots.size) return { rows, statements };
  if (depots.size > 1) return { rows: rows.filter((r) => !exported(r.account)), statements: statements.filter((s) => !exported(s.account)) };
  const [depot] = depots.values();
  // The days the bank's statement speaks for: on those the export gives way.
  const stated = new Set(pdf.map((r) => r.asOf));
  const merge = <T extends Statement>(list: T[]) => list.flatMap((r) => (!exported(r.account) ? [r] : stated.has(r.asOf) ? [] : [{ ...r, account: depot! }]));
  return { rows: merge(rows), statements: merge(statements) };
}
