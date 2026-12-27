/** The receipt review's pure parts. Amounts are integer Rappen; typed text is converted without floats. */

/** "12", "12.5", "-0.30", "12,50" or "1'234.50" as Rappen; null when it is not an amount. */
export function toRappen(text: string): number | null {
  const m = /^(-)?(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(text.replace(/['’\s]/g, ""));
  if (!m) return null;
  const n = Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0"));
  return m[1] && n ? -n : n;
}

export function toText(rappen: number): string {
  const a = Math.abs(rappen);
  return `${rappen < 0 ? "-" : ""}${Math.trunc(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

export interface Data {
  receipt: null | {
    private: boolean;
    status: "review" | "applied";
    transactionId: string | null;
    merchant: string;
    date: string | null;
    currency: string;
    total: string;
    items: { name: string; amount: number; categoryId: string | null }[];
    model: string;
  };
  job: string | null;
  canRead: "yes" | "not_configured" | "unsupported" | "not_parsed" | "parse_failed" | "not_allowed";
  candidates: { id: string; booking_date: string; amount: string; currency: string; counterparty: string | null; text: string; private: boolean }[];
}

export const CANNOT_READ: Record<Exclude<Data["canRead"], "yes">, string> = {
  not_configured: "No model that reads images is set up on this server.",
  unsupported: "Only PNG, JPEG and HEIC photos can be read.",
  not_parsed: "This photo is still being processed. Check again in a moment.",
  parse_failed: "This photo could not be processed. Parse it again before it can be read.",
  not_allowed: "This photo may not be sent to the model. An admin turns that on for the household and whoever uploaded it for themself, under Settings, Household. A photo from before that was possible has to be parsed again first.",
};

const ERRORS: Record<string, string> = {
  items_sum: "The lines do not add up to the total.",
  amount: "The total is not the amount of that booking.",
  currency: "That booking is not in the currency of the receipt.",
  not_spending: "That booking is not spending, so it cannot be split.",
  privacy: "The receipt and the booking are not visible to the same people.",
  taken: "That booking already has a receipt.",
  applied: "This receipt is applied. Remove the split first.",
  not_found: "That is no longer available. Reload the page.",
  not_configured: CANNOT_READ.not_configured,
  not_allowed: CANNOT_READ.not_allowed,
  not_parsed: CANNOT_READ.not_parsed,
  parse_failed: CANNOT_READ.parse_failed,
  unsupported: CANNOT_READ.unsupported,
};

export const receiptError = (status: number | null, code?: string) =>
  status === null ? "Could not reach the server." : status === 401 ? "Your session has ended. Sign in again." : (ERRORS[code ?? ""] ?? `Something went wrong (error ${status}).`);
