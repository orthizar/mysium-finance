/** The Transactions table's state: it lives in the URL, and the server does the work. */
import type { Held } from "./sources";
import type { Unconverted } from "./unconverted";

export type SortKey = "date" | "name" | "category" | "account" | "amount";
export type Sort = [SortKey, "asc" | "desc"];

export interface BookingsView {
  /** "All time" instead of the chosen month. */
  all: boolean;
  q: string;
  dir: "" | "in" | "out";
  cats: string[];
  accts: string[];
  /** As typed, in CHF. */
  min: string;
  max: string;
  sort: Sort[];
  page: number;
  size: number;
}

export interface BookingRow {
  id: string;
  booking_date: string;
  /** In `currency`. */
  amount: string;
  currency: string;
  /** In francs; null without a rate. */
  amount_chf: string | null;
  text: string;
  counterparty: string | null;
  category_id: string;
  category_name: string | null;
  category_source: string | null;
  account_id: string;
  account_kind: string;
  account: string;
  account_name: string | null;
  private: boolean;
  /** RFC 0010: listed but not counted, and why. */
  held: Held | null;
  /** No statement, camt.053 or CSV lists it yet. */
  unconfirmed: boolean;
  sources: string[];
}

export interface BookingsPage {
  rows: BookingRow[];
  total: number;
  in: string;
  out: string;
  /** The part of `out` that no statement lists yet. */
  unconfirmed: string;
  page: number;
  size: number;
  /** `YYYY-MM-DD` to that day's net over all matching rows. */
  /** Null where nothing of the day has a rate. */
  days: Record<string, string | null>;
  /** The days whose net leaves a booking out. */
  unconvertedDays: string[];
  unconverted: Unconverted[];
  accounts: { id: string; kind: string; number: string; name: string | null; currency: string }[];
}

export const SIZES = [25, 50, 100];
const SORT_KEYS: SortKey[] = ["date", "name", "category", "account", "amount"];
/** Dates and amounts start with the largest, texts with A. */
export const firstDirection = (k: SortKey): Sort[1] => (k === "date" || k === "amount" ? "desc" : "asc");
export const DEFAULT_SORT: Sort[] = [["date", "desc"]];

export function parseView(p: URLSearchParams): BookingsView {
  const dir = p.get("dir");
  const sort = (p.get("sort") ?? "")
    .split(",")
    .map((s) => s.split(":"))
    .filter((s): s is Sort => SORT_KEYS.includes(s[0] as SortKey) && (s[1] === "asc" || s[1] === "desc"))
    .slice(0, 3);
  return {
    all: p.get("scope") === "all",
    q: p.get("q") ?? "",
    dir: dir === "in" || dir === "out" ? dir : "",
    cats: p.getAll("category"),
    accts: p.getAll("acct"),
    min: p.get("min") ?? "",
    max: p.get("max") ?? "",
    sort: sort.length ? sort : DEFAULT_SORT,
    page: Math.max(1, Math.trunc(Number(p.get("page"))) || 1),
    size: SIZES.includes(Number(p.get("size"))) ? Number(p.get("size")) : SIZES[0]!,
  };
}

/** The view written into `search`, keeping what is not the table's (the month). Defaults are left out. */
export function viewSearch(search: string, v: BookingsView): string {
  const p = new URLSearchParams(search);
  for (const k of ["scope", "q", "dir", "category", "acct", "min", "max", "sort", "page", "size"]) p.delete(k);
  if (v.all) p.set("scope", "all");
  if (v.q) p.set("q", v.q);
  if (v.dir) p.set("dir", v.dir);
  for (const c of v.cats) p.append("category", c);
  for (const a of v.accts) p.append("acct", a);
  if (v.min) p.set("min", v.min);
  if (v.max) p.set("max", v.max);
  if (v.sort.join() !== DEFAULT_SORT.join()) p.set("sort", v.sort.map((s) => s.join(":")).join(","));
  if (v.page > 1) p.set("page", String(v.page));
  if (v.size !== SIZES[0]) p.set("size", String(v.size));
  return p.toString();
}

/** "1'250.5" to 125050 Rappen, without floats; nothing for what is not an amount. */
export function rappen(chf: string): string | undefined {
  const m = /^(\d{1,12})(?:[.,](\d{0,2}))?$/.exec(chf.replace(/['’\s]/g, ""));
  return m ? String(BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0"))) : undefined;
}

/** The query of `/v1/bookings`, its ids and its export. */
export function apiQuery(v: BookingsView, month: string): string {
  const p = new URLSearchParams(viewSearch("", { ...v, all: false, min: "", max: "" }));
  if (!v.all) p.set("month", month);
  const min = rappen(v.min);
  const max = rappen(v.max);
  if (min) p.set("min", min);
  if (max) p.set("max", max);
  return p.toString();
}

/** What a selection belongs to: any change to which rows match starts a new one. Sorting and paging do not. */
export const selectionKey = (v: BookingsView, month: string) => apiQuery({ ...v, sort: DEFAULT_SORT, page: 1, size: SIZES[0]! }, month) + `|${v.min}|${v.max}`;

/** A header was clicked: sort by it alone, or with shift as a further key; again turns it around. */
export function nextSort(sort: Sort[], key: SortKey, add: boolean): Sort[] {
  const has = sort.find(([k]) => k === key);
  const turned: Sort = [key, has ? (has[1] === "asc" ? "desc" : "asc") : firstDirection(key)];
  if (!add) return [sort.length === 1 ? turned : [key, firstDirection(key)]];
  return has ? sort.map((s) => (s[0] === key ? turned : s)) : [...sort.slice(0, 2), turned];
}

export const hasFilters = (v: BookingsView) => Boolean(v.dir || v.cats.length || v.accts.length || v.min || v.max);
