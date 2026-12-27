const formats = new Map<string, Intl.NumberFormat>();
const format = (currency: string, whole: boolean) => {
  const key = `${currency} ${whole}`;
  let f = formats.get(key);
  if (!f) formats.set(key, (f = new Intl.NumberFormat("de-CH", { style: "currency", currency, currencyDisplay: "code", ...(whole && { maximumFractionDigits: 0 }), signDisplay: "negative" })));
  return f;
};

/**
 * Amounts arrive as integer hundredths of their currency, Rappen for CHF (bigint serialised as a
 * string). de-CH writes a negative one as "CHF-658.62"; it gets the same no-break space as a positive
 * one, "CHF -658.62", and no "-0".
 */
export const money = (rappen: number | string | null | undefined, whole = false, currency = "CHF") =>
  format(currency, whole).format(Number(rappen ?? 0) / 100).replace(/^([A-Z]{3})\s*-\s*/, "$1\u00a0-");

export const day = (iso: string) =>
  new Date(iso).toLocaleDateString("de-CH", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "UTC" });

export const monthName = (ym: string) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
