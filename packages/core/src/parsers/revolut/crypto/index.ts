import { wordLines, type PdfText, type Word } from "../../../pdf";
import { box, check, decimal, evidence, sum, text, total, type Check, type ParsedEvidence, type ParsedHolding } from "../../common";
import type { Parser } from "../../contract";

/** The statement prints no account number: a holder's positions are a depot named after them. */
const DEPOT = "Revolut Crypto";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SYMBOL = /^[A-Z0-9]{1,10}$/;

/** Left edges of the summary's columns (the closing column is right-aligned: anything past `close`). */
const SUM = { open: 181, out: 263, in: 356, close: 450 };

/** Coin quantities are exact decimals with up to ten places: kept as bigint, never floats. */
export function quantity(s: string): bigint | undefined {
  const m = /^(\d[\d,]*)(?:\.(\d{1,10}))?(?: [A-Z0-9]{1,10})?$/.exec(s);
  return m ? BigInt(m[1]!.replace(/,/g, "") + (m[2] ?? "").padEnd(10, "0")) : undefined;
}

/** "1,234.50 CHF" → Rappen. */
function francs(s: string): number | undefined {
  const m = /^(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2}) CHF$/.exec(s);
  return m ? Number(m[1]!.replace(/,/g, "")) * 100 + Number(m[2]) : undefined;
}

const at = (l: Word[], x0: number, width: number) => l.find((w) => w.x0 >= x0 - 4 && w.x0 < x0 + width)?.text ?? "";

/** "Jan 5, 2025, …" → ISO. */
function day(s: string): string | undefined {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})/.exec(s);
  const month = m ? MONTHS.indexOf(m[1]!) + 1 : 0;
  return month ? `${m![3]}-${String(month).padStart(2, "0")}-${m![2]!.padStart(2, "0")}` : undefined;
}

interface Coin {
  name: string;
  close: bigint;
  openValue: number;
  closeValue: number;
}

/**
 * Revolut crypto account statement. Closing positions become holdings; nothing is a booking (the
 * francs move on the fiat statements). The summary and the portfolio must agree with each other and
 * with the printed totals. The transaction and reward lists are not read: their quantities are
 * printed before fees and do not add up to the summary's amounts.
 */
export function parseCrypto(pdf: PdfText): ParsedEvidence {
  const ls = wordLines(pdf.words);
  const lt = ls.map(text);
  const period = /Period (.+?) - (.+)$/m.exec(lt.join("\n"));
  const start = day(period?.[1] ?? "");
  const end = day(period?.[2] ?? "");

  const named = ls.find((l) => l.some((w) => w.text.startsWith("Account name")));
  const holder = text(named?.filter((w) => w.x0 >= 340) ?? []);
  const coins = new Map<string, Coin>();
  const holdings: ParsedHolding[] = [];
  const bad = { summary: 0, portfolio: 0 };
  let section: "summary" | "portfolio" | undefined;
  let openTotal: number | undefined;
  let closeTotal: number | undefined;
  let cryptoValue: number | undefined;
  let totals: Word[] | undefined;
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i]!;
    const t = lt[i]!;
    if (t === "Account summary") section = "summary";
    else if (t === "Portfolio breakdown") section = "portfolio";
    if (!section) continue;
    const symbol = l[0]!.x0 < 70 && SYMBOL.test(l[0]!.text) ? l[0]!.text : undefined;

    if (section === "summary") {
      if (l[0]!.text.startsWith("Total")) {
        [openTotal, closeTotal] = l.map((w) => francs(w.text)).filter((n): n is number => n !== undefined);
        totals = l;
        section = undefined;
      } else if (symbol && at(l, SUM.out, 60)) {
        // Quantities on the line above, CHF values on the line below.
        const above = ls[i - 1] ?? [];
        const below = ls[i + 1] ?? [];
        const open = quantity(at(above, SUM.open, 60));
        const close = quantity(above.find((w) => w.x0 > SUM.close)?.text ?? "");
        const out = quantity(at(l, SUM.out, 60));
        const inn = quantity(at(l, SUM.in, 60));
        const openValue = francs(at(below, SUM.open, 60));
        const closeValue = francs(below.find((w) => w.x0 > SUM.close)?.text ?? "");
        if (open === undefined || close === undefined || out === undefined || inn === undefined || openValue === undefined || closeValue === undefined || open - out + inn !== close) bad.summary++;
        coins.set(symbol, { name: l[1]?.text ?? symbol, close: close ?? 0n, openValue: openValue ?? 0, closeValue: closeValue ?? 0 });
      }
    } else if (section === "portfolio") {
      if (t.startsWith("Crypto value")) {
        cryptoValue = francs(l.at(-1)!.text);
        section = undefined;
      } else if (symbol) {
        const coin = coins.get(symbol);
        const units = at(l, 225, 70);
        const price = francs(at(l, 308, 50));
        const value = francs(at(l, 366, 80));
        if (!coin || quantity(units) !== coin.close || value !== coin.closeValue || price === undefined || !end) bad.portfolio++;
        else holdings.push({ date: end, isin: `crypto:${symbol}`, name: coin.name, currency: "CHF", units: decimal(units.replace(/,/g, ""))!, price: price / 100, value, box: box(l) });
      }
    }
  }
  const all = [...coins.values()];
  const checks: Check[] = [
    total("closing values of the coins = total", closeTotal ?? -1, sum(all.map((c) => c.closeValue)), "money"),
    total("opening values of the coins = total", openTotal ?? -1, sum(all.map((c) => c.openValue)), "money"),
    total("portfolio values = crypto value", cryptoValue ?? -1, sum(holdings.map((h) => h.value)), "money"),
    total("crypto value = closing total", closeTotal ?? -1, cryptoValue ?? -2, "money"),
    check("coins where opening − out + in differs from closing", 0, bad.summary, "count"),
    check("portfolio rows that differ from the summary", 0, bad.portfolio, "count"),
    check("coins still held that are in the portfolio", all.filter((c) => c.close > 0n).length, holdings.length, "count"),
    check("statement period found", 1, start && end ? 1 : 0, "count"),
    check("account holder found", 1, holder ? 1 : 0, "count"),
  ];
  return evidence("revolut_crypto", checks, {
    date: end,
    account: holder ? `${DEPOT} ${holder}` : undefined,
    fields: { periodStart: start ?? "", periodEnd: end ?? "", openingValue: openTotal ?? 0, total: closeTotal ?? 0 },
    holdings,
    boxes: totals ? [{ label: "total", box: box(totals) }] : [],
  });
}

export const parser: Parser = {
  id: "revolut.crypto",
  kind: "revolut_crypto",
  institution: "Revolut",
  country: "CH",
  docType: "evidence",
  // The export is named by a random id: only the content identifies it.
  detect: ({ pdf }) => {
    const lt = pdf ? wordLines(pdf.words.filter((w) => w.page === 1)).map(text) : [];
    return lt.includes("Crypto Account Statement") && lt.some((t) => t.startsWith("Revolut")) ? { confidence: 0.9, reason: "title and issuer on page 1" } : null;
  },
  parse: (doc) => parseCrypto(doc.pdf!),
};
