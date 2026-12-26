/**
 * The currencies an account can be in (RFC 0012). All have two decimals, so a `bigint` amount is
 * hundredths of the row's currency (Rappen for CHF). One with 0 or 3 decimals needs an exponent in
 * formatting, parsing and conversion first.
 */
export const CURRENCIES = ["CHF", "EUR", "USD", "GBP"] as const;
export type Currency = (typeof CURRENCIES)[number];
export const isCurrency = (s: unknown): s is Currency => (CURRENCIES as readonly unknown[]).includes(s);

/** The account segment of a dedupe key: the number for CHF, so stored keys stay as they are, else `number/EUR`. */
export const accountKey = (number: string, currency: string) => (currency === "CHF" ? number : `${number}/${currency}`);
