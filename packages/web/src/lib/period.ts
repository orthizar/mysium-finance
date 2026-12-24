/**
 * The shared month period (UI rework spec 3.1). The month lives in the URL as `?m=YYYY-MM`; absent
 * means the last complete month, because a partial month always reads "low".
 */
import { addMonths } from "./month";

/** The screens that follow the period. Documents is filed by upload date, not by month. */
export const PERIOD_ROUTES: readonly string[] = ["/", "/insights", "/transactions"];

/** Today as YYYY-MM-DD where the statements are from. */
export const todayZurich = (now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

export const defaultMonth = (today: string) => addMonths(today.slice(0, 7), -1);

/** The month `?m=` asks for, or the default when it is absent, malformed or in the future. */
export function resolveMonth(m: string | string[] | null | undefined, today: string): string {
  return typeof m === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) && m <= today.slice(0, 7) ? m : defaultMonth(today);
}

/** `path` showing `month`, keeping the other parameters. The default month is left out of the URL. */
export function monthHref(path: string, search: string, month: string, today: string): string {
  const q = new URLSearchParams(search);
  if (month === defaultMonth(today)) q.delete("m");
  else q.set("m", month);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

export const monthTitle = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** "so far, day 17 of 31" for the current month; nothing for a complete one. */
export function partialLabel(month: string, today: string): string | undefined {
  if (month !== today.slice(0, 7)) return undefined;
  const [y, m] = month.split("-").map(Number);
  return `so far, day ${Number(today.slice(8, 10))} of ${new Date(Date.UTC(y!, m!, 0)).getUTCDate()}`;
}
