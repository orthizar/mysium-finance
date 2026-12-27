/**
 * Who the money went to or came from, from a booking's text and details.
 *
 * Card bills carry the merchant in the text. Account statements start with a
 * label ("APPLE PAY", "TWINT GELD EMPFANGEN VOM", "GUTSCHRIFT") that wraps
 * onto the detail lines unpredictably, so text and details are read as one
 * list of segments and the first one that is not a label or a reference wins.
 */
const SKIP = [
  /^(APPLE PAY|GOOGLE PAY|TWINT|SAMSUNG PAY)\b/i,
  /^(KAUF|BEZUG|GUTSCHRIFT|LASTSCHRIFT|ZAHLUNG|E-FINANCE|KONTOÜBERTRAG|ÜBERWEISUNG|GIRO|ESR|QR|BARGELD|GELD|DAUERAUFTRAG|AUFTRAG)\b/i,
  /^[A-Z]{3}\s+[\d'.]+\s+ZUM KURS VON/i,
  /^(ONLINE-)?SHOPPING VOM/i,
  // A foreign card purchase: the converted amount and the surcharge, whole or wrapped apart.
  /^BETRAG (IN )?KONTOWÄHRUNG/i,
  /^(\d{1,2}([.,]\d{1,2})? ?% ?)?BEARBEITUNGSZUSCHLAG/i,
  /^\d{1,2}([.,]\d{1,2})? ?%$/,
  /^([A-Z]{3} )?\d[\d']*\.\d{2}$/,
  /^ZUM KURS/i,
  /^[A-Z]{3}\s+ZUM KURS/i,
  /^(VOM|VON|AN) (\d{2}\.|TELEFON)/i,
  /^VOM$/i,
  /^\d{2}\.\d{2}\.\d{2,4}$/,
  /^KARTEN NR\./i,
  /^[A-Z]{2}\d{2}[A-Z0-9 ]{10,}$/,
  /^(ABSENDER|EMPFÄNGER|MITTEILUNGEN|REFERENZEN|AUFTRAGGEBER|ZAHLUNGSZWECK):?$/i,
  /^\d[\d ]{8,}$/,
  // Not a name: how a Yuh transfer is labelled.
  /^Transfer$/i,
];

export function counterparty(text: string, details: string[]): string {
  const segs = [text, ...details].map((s) => s.trim()).filter(Boolean);
  return clean(segs.find((s) => !SKIP.some((r) => r.test(s))) ?? text);
}

/** "Name  (CH)" to "Name". A linear scan: `\s+\(..\)$` backtracks quadratically on long runs of spaces. */
export function stripCountry(s: string): string {
  const m = /\((?:CH|DE|FR|IT|AT)\)$/i.exec(s);
  if (!m || m.index === 0 || !/\s/.test(s[m.index - 1]!)) return s;
  return s.slice(0, m.index).trimEnd();
}

const clean = (s: string) => stripCountry(s).replace(/\s{2,}/g, " ").trim();
