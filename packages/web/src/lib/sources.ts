/** A booking's sources (RFC 0010): where a payment was recorded, and why a row is not counted. */

export const SOURCE_LABEL: Record<string, string> = {
  statement: "Statement",
  camt053: "camt.053",
  csv: "CSV",
  receipt: "Receipt",
  confirmation: "Confirmation",
  wallet: "Wallet",
  notification: "Notification",
  card: "Card notification",
  payment: "TWINT",
  debit: "Debit notice",
  credit: "Credit notice",
};

export const FROM_FILE = ["statement", "camt053", "csv"];

/** A single statement is what every booking has: a badge only says something when there is more, or else. */
export const badges = (sources: string[]) => (sources.length === 1 && FROM_FILE.includes(sources[0]!) ? [] : sources);

export type Held = "duplicate" | "uncovered" | "foreign";

export const HELD_LABEL: Record<Held, string> = { duplicate: "Possible duplicate", uncovered: "Not on statement", foreign: "Foreign currency" };

export const HELD_TEXT: Record<Held, string> = {
  duplicate: "A statement line may be this same payment, and it is not clear which. It is not counted until you decide.",
  uncovered: "Your statements cover these days and do not contain this payment. It is not counted until you decide.",
  foreign: "This payment is not in the currency of its account, so it is not counted. Choose the statement line it belongs to, or delete it.",
};

export interface SourceRow {
  id: string;
  kind: string;
  notice?: string;
  amount: string;
  currency: string;
  date: string;
  purchase_date: string | null;
  occurred_at: string | null;
  merchant: string;
  card: string | null;
  file_id: string | null;
  mine: boolean;
}
