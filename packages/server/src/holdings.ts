/**
 * The holdings that count. A bank's holdings statement and an e-tax statement may both state a
 * position; both are stored, and one is chosen here, when reading, so deleting either document
 * brings the other back. Every reader of holdings goes through this.
 */
import { db, schema, type Scoped } from "@finance/core";
import { visible, type Ctx } from "./scope";

const { holdings } = schema;

export type Holding = typeof holdings.$inferSelect & {
  /** A row without a depot number that looks like a tax statement's: it may be another depot or bank. */
  possibleDuplicate: boolean;
};

const digits = (account: string) => account.replace(/[^0-9A-Za-z]/g, "");

/** "123-456" and "123-456 789": one number may be the other without its suffix. */
const shortened = (a: string, b: string) => Math.min(a.length, b.length) >= 6 && (a.startsWith(b) || b.startsWith(a));

/** A tax statement may name the depot by its IBAN, which contains the account number a portfolio prints. */
const inIban = (iban: string, number: string) => /^CH\d{19}$/.test(iban) && /^\d{7,}$/.test(number) && iban.slice(4).includes(number);

export async function effectiveHoldings(tx: Scoped, ctx: Ctx): Promise<Holding[]> {
  const rows = await db(tx).select().from(holdings).where(visible(holdings, ctx));
  const key = (h: { asOf: string; isin: string }) => `${h.asOf}|${h.isin}`;
  const tax = new Map<string, typeof rows>();
  for (const h of rows) if (h.source === "tax") tax.set(key(h), [...(tax.get(key(h)) ?? []), h]);
  return rows.flatMap((h) => {
    const stated = h.source === "tax" ? [] : (tax.get(key(h)) ?? []);
    if (!h.account) return [{ ...h, possibleDuplicate: stated.some((t) => t.units === h.units && t.value === h.value) }];
    const own = digits(h.account);
    // A shortened number alone is not enough: the units must agree too.
    const counted = stated.some((t) => !!t.account && (digits(t.account) === own || ((shortened(digits(t.account), own) || inIban(digits(t.account), own)) && t.units === h.units)));
    return counted ? [] : [{ ...h, possibleDuplicate: false }];
  });
}
