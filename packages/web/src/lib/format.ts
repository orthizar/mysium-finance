const chf = new Intl.NumberFormat("de-CH", { style: "currency", currency: "CHF", signDisplay: "negative" });
const chf0 = new Intl.NumberFormat("de-CH", { style: "currency", currency: "CHF", maximumFractionDigits: 0, signDisplay: "negative" });

/**
 * Amounts arrive as integer Rappen (bigint serialised as a string). de-CH writes a negative one as
 * "CHF-658.62"; it gets the same no-break space as a positive one, "CHF -658.62", and no "-0".
 */
export const money = (rappen: number | string | null | undefined, whole = false) =>
  (whole ? chf0 : chf).format(Number(rappen ?? 0) / 100).replace(/^CHF\s*-\s*/, "CHF -");

/** An amount in its account's currency: francs as `money`, else "EUR -12.50". */
export const inCurrency = (minor: number | string, currency: string) =>
  currency === "CHF" ? money(minor) : `${currency} ${(Number(minor) / 100).toFixed(2)}`;

export const day = (iso: string) =>
  new Date(iso).toLocaleDateString("de-CH", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "UTC" });

export const monthName = (ym: string) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
