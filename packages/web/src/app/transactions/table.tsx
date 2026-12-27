"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Fragment, useEffect, useRef, useState, useTransition, ViewTransition } from "react";
import { CategorySheet } from "@/components/category-sheet";
import { LeftOut } from "@/components/left-out";
import { PrivateBadge } from "@/components/private-badge";
import { SourceBadges } from "@/components/source-badges";
import { Button, buttonClass } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Field, Input, Select } from "@/components/ui/field";
import { Section } from "@/components/ui/section";
import { Sheet, SheetActions } from "@/components/ui/sheet";
import { apiQuery, hasFilters, nextSort, selectionKey, SIZES, viewSearch, type BookingRow, type BookingsPage, type BookingsView, type SortKey } from "@/lib/bookings";
import { call, saveError } from "@/lib/call";
import type { Category } from "@/lib/categories";
import { cx } from "@/lib/cx";
import { day, money } from "@/lib/format";
import { kindLabel } from "@/lib/household";
import { useFlip } from "@/lib/use-flip";

const UNCATEGORISED = "other.uncategorised";
/** The most ids one selection may hold (the server's limit). */
const MAX_IDS = 5000;

type Column = "date" | "category" | "account";
/** Unset follows the width: a phone keeps the name and the amount, the rest of the columns join as there is room. */
const AUTO: Record<Column, string> = { date: "hidden sm:table-cell", category: "hidden md:table-cell", account: "hidden xl:table-cell" };
const COLUMN_NAME: Record<Column, string> = { date: "Date", category: "Category", account: "Account" };
interface Prefs {
  compact?: boolean;
  group?: boolean;
  cols?: Partial<Record<Column, boolean>>;
}

// The column is headed CHF, so a franc row carries the sign and the figure only: it fits a phone. A
// row in another currency names it, with its franc value under it.
const figure = new Intl.NumberFormat("de-CH", { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero" });
const signed = (v: number | string) => figure.format(Number(v) / 100);
const longDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const nameOf = (r: BookingRow) => r.counterparty || r.text;
const accountName = (a: { kind: string; number: string; name: string | null; currency?: string }) =>
  (a.name || `${kindLabel(a.kind)} ${a.number.replace(/\s+/g, "").slice(-4)}`) + (a.currency && a.currency !== "CHF" ? ` ${a.currency}` : "");

/** The search words, marked where they appear. */
function Marked({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return (
    <>
      {text.split(re).map((part, i) => (i % 2 ? <mark key={i} className="rounded-sm bg-signal/35 text-inherit">{part}</mark> : part))}
    </>
  );
}

export function BookingsTable({ data, view, month, title, categories }: { data: BookingsPage; view: BookingsView; month: string; title: string; categories: Category[] }) {
  const router = useRouter();
  const search = useSearchParams().toString();
  const [pending, start] = useTransition();
  const [q, setQ] = useState(view.q);
  const [sent, setSent] = useState(view.q);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [sheet, setSheet] = useState<"filters" | "view" | "category">();
  const [prefs, setPrefs] = useState<Prefs>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [focusRow, setFocusRow] = useState(0);
  const searchBox = useRef<HTMLInputElement>(null);
  const listed = useRef("");
  const body = useRef<HTMLTableSectionElement>(null);

  const go = (change: Partial<BookingsView>) => {
    const next = { ...view, page: 1, ...change };
    const s = viewSearch(search, next);
    if (next.q !== view.q) setSent(next.q);
    start(() => router.replace(s ? `/transactions?${s}` : "/transactions", { scroll: false }));
  };

  // The box follows the URL when it changes from elsewhere (back, a chip), not while a search of ours is under way.
  const [urlQ, setUrlQ] = useState(view.q);
  if (view.q !== urlQ) {
    setUrlQ(view.q);
    if (view.q !== sent) {
      setQ(view.q);
      setSent(view.q);
    }
  }
  useEffect(() => {
    if (q.trim() === sent) return;
    const t = setTimeout(() => go({ q: q.trim() }), 300);
    return () => clearTimeout(t);
  });

  // A change to the month, the search or a filter starts a new selection: a bulk change must not
  // reach rows that are no longer listed.
  const scope = selectionKey(view, month);
  const [selectionScope, setSelectionScope] = useState(scope);
  if (selectionScope !== scope) {
    setSelectionScope(scope);
    setSelected(new Set());
  }
  useEffect(() => {
    listed.current = scope;
  }, [scope]);

  useEffect(() => {
    try {
      setPrefs(JSON.parse(localStorage.getItem("bookings-table") ?? "{}") as Prefs);
    } catch {
      // Private mode: the defaults do.
    }
    const slash = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || (e.target as HTMLElement).closest("input,select,textarea,dialog")) return;
      e.preventDefault();
      searchBox.current?.focus();
    };
    addEventListener("keydown", slash);
    return () => removeEventListener("keydown", slash);
  }, []);
  const prefer = (p: Prefs) => {
    const next = { ...prefs, ...p };
    setPrefs(next);
    try {
      localStorage.setItem("bookings-table", JSON.stringify(next));
    } catch {
      // Not kept, still applied.
    }
  };

  const { rows, total, page, size } = data;
  // Re-sorting moves the rows that stay, from where they were.
  useFlip(body, JSON.stringify(view.sort));
  const pages = Math.max(1, Math.ceil(total / size));
  const words = view.q.split(/\s+/).filter((w) => w && !/^[<>]/.test(w));
  const grouped = (prefs.group ?? true) && view.sort[0]![0] === "date";
  const col = (c: Column) => (prefs.cols?.[c] === undefined ? AUTO[c] : prefs.cols[c] ? "" : "hidden");
  const onPage = rows.filter((r) => selected.has(r.id)).length;
  const net = BigInt(data.in) - BigInt(data.out);
  // With money in another currency the figures say which they are in.
  const mixed = data.accounts.some((a) => a.currency !== "CHF") || rows.some((r) => r.currency !== "CHF");
  const inFrancs = mixed ? "CHF " : "";

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  };
  const togglePage = () => {
    const next = new Set(selected);
    for (const r of rows) if (onPage === rows.length) next.delete(r.id);
    else next.add(r.id);
    setSelected(next);
  };
  const selectAll = async () => {
    setError(undefined);
    const r = await fetch(`/api/v1/bookings/ids?${apiSearch}`).catch(() => null);
    if (!r?.ok) return setError("Could not select them. Try again.");
    const { ids } = (await r.json()) as { ids: string[] };
    if (listed.current === scope) setSelected(new Set(ids));
  };

  const open = (id: string) => router.push(`/transactions/${id}`);
  const keys = (e: React.KeyboardEvent<HTMLTableRowElement>, i: number, id: string) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") return open(id);
    if (e.key === " ") {
      e.preventDefault();
      return toggle(id);
    }
    const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    body.current?.querySelectorAll<HTMLElement>("tr[data-row]")[Math.max(0, Math.min(rows.length - 1, to))]?.focus();
  };

  // The server takes Rappen and the month, not the URL's parameters.
  const apiSearch = apiQuery(view, month);
  const exportSelection = async () => {
    setError(undefined);
    const r = await fetch("/api/v1/bookings/export", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [...selected] }) }).catch(() => null);
    if (!r?.ok) return setError("Could not export. Try again.");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await r.blob());
    a.download = `bookings-${selected.size}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const categorise = async (category: string) => {
    setBusy(true);
    setError(undefined);
    const r = await call("POST", "/bookings/category", { ids: [...selected], category });
    setBusy(false);
    if (!r.ok) return setError(saveError(r));
    setSheet(undefined);
    setSelected(new Set());
    router.refresh();
  };

  const chips: [string, Partial<BookingsView>][] = [
    ...(view.dir ? [[view.dir === "in" ? "Money in" : "Money out", { dir: "" }] as [string, Partial<BookingsView>]] : []),
    ...view.cats.map((c): [string, Partial<BookingsView>] => [categories.find((x) => x.id === c)?.name ?? c, { cats: view.cats.filter((x) => x !== c) }]),
    ...view.accts.map((a): [string, Partial<BookingsView>] => {
      const acct = data.accounts.find((x) => x.id === a);
      return [acct ? accountName(acct) : "Account", { accts: view.accts.filter((x) => x !== a) }];
    }),
    ...(view.min ? [[`From CHF ${view.min}`, { min: "" }] as [string, Partial<BookingsView>]] : []),
    ...(view.max ? [[`Up to CHF ${view.max}`, { max: "" }] as [string, Partial<BookingsView>]] : []),
  ];

  const head = (key: SortKey, label: string, className?: string) => {
    const i = view.sort.findIndex(([k]) => k === key);
    const dir = view.sort[i]?.[1];
    return (
      <th scope="col" aria-sort={dir ? (dir === "asc" ? "ascending" : "descending") : "none"} className={cx("sticky top-0 z-10 border-b border-input bg-popover px-2 text-left font-medium text-muted-foreground", className)}>
        <button type="button" onClick={(e) => go({ sort: nextSort(view.sort, key, e.shiftKey) })} className={cx("inline-flex min-h-11 items-center gap-1 rounded-lg whitespace-nowrap hover:text-foreground", key === "amount" && "w-full justify-end")}>
          {label}
          <span aria-hidden className={cx("text-xs", i < 0 && "opacity-50")}>
            {dir ? (dir === "asc" ? "↑" : "↓") : "↕"}
            {i >= 0 && view.sort.length > 1 && <sup>{i + 1}</sup>}
          </span>
        </button>
      </th>
    );
  };
  // On a phone the first two columns stay while the others scroll under them.
  const PIN_CHECK = "max-lg:sticky max-lg:left-0 max-lg:bg-popover";
  const PIN_NAME = "max-lg:sticky max-lg:left-11 max-lg:bg-popover";
  const cell = cx("border-b border-border px-2 align-middle", prefs.compact ? "h-12 sm:h-10" : "h-14");

  return (
    <>
      <Section aria-label="Bookings" aria-busy={pending}>
        <div className="flex flex-wrap items-center gap-2">
          <div role="search" className="min-w-0 basis-full sm:basis-64 sm:flex-1">
            <Field label="Search bookings" labelStyle="sr">
              <Input
                ref={searchBox}
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setQ("");
                  if (e.key === "Enter") go({ q: q.trim() });
                }}
                placeholder="Search bookings"
                autoComplete="off"
                enterKeyHint="search"
                aria-keyshortcuts="/"
                title={'All words must match: name, category, account, month, weekday or amount. ">100" and "<20" filter by size.'}
              />
            </Field>
          </div>
          <div role="group" aria-label="Scope" className="flex gap-1">
            <Button aria-pressed={!view.all} onClick={() => go({ all: false })} className="aria-pressed:border-signal aria-pressed:bg-signal/25">This month</Button>
            <Button aria-pressed={view.all} onClick={() => go({ all: true })} className="aria-pressed:border-signal aria-pressed:bg-signal/25">All time</Button>
          </div>
          <Button aria-haspopup="dialog" onClick={() => setSheet("filters")}>
            Filters
            {chips.length > 0 && <span className="rounded-full bg-signal/30 px-2 text-xs tabular-nums">{chips.length}</span>}
          </Button>
          <Button aria-haspopup="dialog" onClick={() => setSheet("view")}>View</Button>
          {total > 0 && (
            <a href={`/api/v1/bookings/export?${apiSearch}`} download className={buttonClass()}>
              Export CSV
            </a>
          )}
        </div>

        {chips.length > 0 && (
          <ul aria-label="Active filters" className="mt-2 flex flex-wrap gap-2">
            {chips.map(([label, change]) => (
              <li key={label}>
                <Button aria-label={`Remove filter ${label}`} onClick={() => go(change)}>
                  {label} <span aria-hidden>×</span>
                </Button>
              </li>
            ))}
          </ul>
        )}

        <p role="status" className="mt-3 text-sm text-muted-foreground tabular-nums">
          {title}: {total} {total === 1 ? "booking" : "bookings"} · in {money(data.in)} · out {money(data.out)}
          {Number(data.unconfirmed) > 0 && `, of which ${money(data.unconfirmed)} not yet on a statement`}
        </p>
        <LeftOut lines={[{ label: "Not in these totals", items: data.unconverted }]} />
        {rows.length > 0 && onPage === rows.length && total > selected.size && total <= MAX_IDS && (
          <button type="button" onClick={selectAll} className="min-h-11 text-sm text-brand-ink underline">
            Select all {total}
          </button>
        )}
        {error && sheet !== "category" && <p role="alert" className="text-sm text-critical-ink">{error}</p>}

        {rows.length === 0 ? (
          <Empty
            title={view.q ? `No booking matches “${view.q}”` : hasFilters(view) ? "No booking matches these filters" : `No documents cover ${title}`}
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {hasFilters(view) && <Button onClick={() => go({ dir: "", cats: [], accts: [], min: "", max: "" })}>Clear filters</Button>}
                {!view.all && <Button onClick={() => go({ all: true })}>Search all time</Button>}
                {!view.all && !view.q && !hasFilters(view) && <Link href="/upload" className={buttonClass({ variant: "primary" })}>Upload a statement</Link>}
              </div>
            }
          />
        ) : (
          <div className={cx("relative mt-2 max-h-[70dvh] overflow-auto overscroll-x-contain", pending && "opacity-60")}>
            <table className="w-full border-separate border-spacing-0 text-sm">
              <caption className="sr-only">
                Bookings, {title}. Arrows move between rows, Space selects, Enter opens. Shift-click a header to sort by a second column.
              </caption>
              <thead>
                <tr>
                  <th scope="col" className={cx("sticky top-0 left-0 z-20 w-11 border-b border-input bg-popover")}>
                    <label className="flex size-11 cursor-pointer items-center justify-center">
                      <input
                        type="checkbox"
                        className="size-4 accent-(--primary)"
                        aria-label={`Select all ${rows.length} on this page`}
                        checked={onPage === rows.length}
                        ref={(el) => {
                          if (el) el.indeterminate = onPage > 0 && onPage < rows.length;
                        }}
                        onChange={togglePage}
                      />
                    </label>
                  </th>
                  {head("name", "Description", "max-lg:left-11 max-lg:z-20")}
                  {head("date", "Date", col("date"))}
                  {head("category", "Category", col("category"))}
                  {head("account", "Account", col("account"))}
                  {head("amount", mixed ? "Amount" : "CHF", "text-right max-lg:w-full")}
                </tr>
              </thead>
              <tbody ref={body}>
                {rows.map((r, i) => (
                  <Fragment key={r.id}>
                    {grouped && r.booking_date !== rows[i - 1]?.booking_date && (
                      <tr>
                        <th colSpan={6} scope="colgroup" className="border-b border-border bg-muted px-2 py-1.5 text-left font-medium text-muted-foreground">
                          <span className="sticky left-2 inline-flex gap-3">
                            {longDay(r.booking_date)}
                            <span className="text-foreground tabular-nums">
                              {data.days[r.booking_date.slice(0, 10)] === null ? (
                                <span className="text-warning-ink">without a rate</span>
                              ) : (
                                <>
                                  {inFrancs}
                                  {signed(data.days[r.booking_date.slice(0, 10)] ?? 0)}
                                  {data.unconvertedDays.includes(r.booking_date.slice(0, 10)) && <span className="text-warning-ink"> + without a rate</span>}
                                </>
                              )}
                            </span>
                          </span>
                        </th>
                      </tr>
                    )}
                    <tr
                      data-row
                      data-flip={r.id}
                      tabIndex={i === Math.min(focusRow, rows.length - 1) ? 0 : -1}
                      onFocus={() => setFocusRow(i)}
                      onKeyDown={(e) => keys(e, i, r.id)}
                      onClick={(e) => !(e.target as HTMLElement).closest("a,button,input,label") && open(r.id)}
                      className={cx("cursor-pointer transition-colors duration-(--duration-state) hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", selected.has(r.id) && "bg-signal/15")}
                    >
                      <td className={cx(cell, PIN_CHECK, "w-11 px-0!")}>
                        <label className={cx("flex w-11 cursor-pointer items-center justify-center", prefs.compact ? "h-11 sm:h-9" : "h-11")}>
                          <input type="checkbox" tabIndex={-1} className="size-4 accent-(--primary)" checked={selected.has(r.id)} onChange={() => toggle(r.id)} aria-label={`Select ${nameOf(r)}, ${money(r.amount, false, r.currency)}`} />
                        </label>
                      </td>
                      <td className={cx(cell, PIN_NAME, mixed ? "max-lg:w-28 max-lg:max-w-28 max-lg:min-w-28" : "max-lg:w-36 max-lg:max-w-36 max-lg:min-w-36", "lg:w-full lg:max-w-0 lg:min-w-48")}>
                        <div className="flex items-center gap-2">
                          {/* The name travels to the title of the booking's page. */}
                          <ViewTransition name={`booking-${r.id}`} share="morph" default="none">
                            <Link href={`/transactions/${r.id}`} tabIndex={-1} className="relative min-w-0 font-medium after:absolute after:inset-x-0 after:-inset-y-3">
                              <span className="block truncate"><Marked text={nameOf(r)} words={words} /></span>
                            </Link>
                          </ViewTransition>
                          {r.private && <PrivateBadge />}
                        </div>
                        {/* What the hidden columns hold, where there is no room for them. */}
                        <p className="truncate text-xs text-muted-foreground md:hidden">
                          <span className="sm:hidden">{day(r.booking_date)} · </span>
                          <span className={r.category_id === UNCATEGORISED ? "text-warning-ink" : ""}>{r.category_id === UNCATEGORISED ? "Needs a category" : <Marked text={r.category_name ?? ""} words={words} />}</span>
                        </p>
                        {(r.held || r.unconfirmed || r.sources.length > 1) && (
                          <p className="flex flex-wrap gap-1 py-0.5">
                            <SourceBadges sources={r.sources} unconfirmed={r.unconfirmed} held={r.held} />
                          </p>
                        )}
                      </td>
                      <td className={cx(cell, col("date"), "whitespace-nowrap text-muted-foreground tabular-nums")}>{day(r.booking_date)}</td>
                      <td className={cx(cell, col("category"), "whitespace-nowrap")}>
                        {r.category_id === UNCATEGORISED ? (
                          <span className="text-warning-ink">Needs a category</span>
                        ) : (
                          <>
                            <Marked text={r.category_name ?? ""} words={words} />
                            {r.category_source === "model" || r.category_source === "llm" ? <span className="text-muted-foreground"> · suggested</span> : null}
                          </>
                        )}
                      </td>
                      <td className={cx(cell, col("account"), "whitespace-nowrap text-muted-foreground")}>{accountName({ kind: r.account_kind, number: r.account, name: r.account_name, currency: data.accounts.find((a) => a.id === r.account_id)?.currency })}</td>
                      <td className={cx(cell, "text-right font-medium whitespace-nowrap tabular-nums max-lg:w-full", Number(r.amount) > 0 && "text-good-ink", r.held && "text-muted-foreground line-through")}>
                        {r.currency !== "CHF" && `${r.currency} `}
                        {signed(r.amount)}
                        {r.currency !== "CHF" && (
                          <span className={cx("block text-xs font-normal", r.amount_chf === null ? "text-warning-ink" : "text-muted-foreground")}>{r.amount_chf === null ? "no rate" : `≈ CHF ${signed(r.amount_chf)}`}</span>
                        )}
                        {r.held && <span className="sr-only"> (not counted)</span>}
                      </td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-medium">
                  <td className="sticky bottom-0 left-0 z-10 border-t border-input bg-popover" />
                  <th scope="row" className="sticky bottom-0 z-10 h-12 border-t border-input bg-popover px-2 text-left font-medium max-lg:left-11">
                    Total of {total}
                  </th>
                  <td className={cx("sticky bottom-0 border-t border-input bg-popover", col("date"))} />
                  <td className={cx("sticky bottom-0 border-t border-input bg-popover", col("category"))} />
                  <td className={cx("sticky bottom-0 border-t border-input bg-popover", col("account"))} />
                  <td className="sticky bottom-0 border-t border-input bg-popover px-2 text-right whitespace-nowrap tabular-nums">
                    {inFrancs}
                    {signed(String(net))}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {total > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
            <div className="flex items-center gap-2">
              <span aria-hidden>Rows</span>
              <Field label="Rows per page" labelStyle="sr">
                <Select value={size} onChange={(e) => go({ size: Number(e.target.value) })}>
                  {SIZES.map((n) => <option key={n}>{n}</option>)}
                </Select>
              </Field>
            </div>
            <div className="flex items-center gap-2">
              <span className="tabular-nums">
                {(page - 1) * size + 1}–{Math.min(total, page * size)} of {total}
              </span>
              <Button size="icon" aria-label="Previous page" disabled={page <= 1} onClick={() => go({ page: page - 1 })}>
                <span aria-hidden>‹</span>
              </Button>
              <Button size="icon" aria-label="Next page" disabled={page >= pages} onClick={() => go({ page: page + 1 })}>
                <span aria-hidden>›</span>
              </Button>
            </div>
          </div>
        )}
      </Section>

      {selected.size > 0 && (
        <>
          {/* Room to scroll the pager out from under the bar. */}
          <div aria-hidden className="h-16" />
          <div role="region" aria-label="Selection" className="fixed inset-x-2 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-30 mx-auto flex max-w-md items-center justify-between gap-2 rounded-xl border border-input bg-popover p-2 pl-4 shadow-lg lg:bottom-5">
            <span className="text-sm whitespace-nowrap tabular-nums">{selected.size} selected</span>
            <div className="flex gap-1">
              <Button variant="primary" onClick={() => { setError(undefined); setSheet("category"); }}>Categorise</Button>
              <Button onClick={exportSelection}>Export</Button>
              <Button size="icon" variant="ghost" aria-label="Clear selection" onClick={() => setSelected(new Set())}>
                <span aria-hidden>×</span>
              </Button>
            </div>
          </div>
        </>
      )}

      <CategorySheet open={sheet === "category"} onClose={() => setSheet(undefined)} onPick={categorise} categories={categories} busy={busy} error={error} title={`Categorise ${selected.size} ${selected.size === 1 ? "booking" : "bookings"}`} />

      <Sheet open={sheet === "filters"} onClose={() => setSheet(undefined)} title="Filters">
        <Filters key={String(sheet)} view={view} data={data} categories={categories} apply={(change) => { setSheet(undefined); go(change); }} />
      </Sheet>

      <Sheet open={sheet === "view"} onClose={() => setSheet(undefined)} title="View">
        <fieldset>
          <legend className="text-sm font-medium">Row height</legend>
          <div className="mt-1 flex gap-2">
            {[false, true].map((compact) => (
              <Button key={String(compact)} aria-pressed={Boolean(prefs.compact) === compact} onClick={() => prefer({ compact })} className="aria-pressed:border-signal aria-pressed:bg-signal/25">
                {compact ? "Compact" : "Comfortable"}
              </Button>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="text-sm font-medium">Columns</legend>
          {(Object.keys(AUTO) as Column[]).map((c) => (
            <Check
              key={c}
              label={COLUMN_NAME[c]}
              // Unset follows the width, so the box shows what the screen shows.
              checked={prefs.cols?.[c] ?? (typeof matchMedia === "function" && matchMedia(c === "date" ? "(min-width: 640px)" : c === "category" ? "(min-width: 768px)" : "(min-width: 1280px)").matches)}
              onChange={(on) => prefer({ cols: { ...prefs.cols, [c]: on } })}
            />
          ))}
          <Check label="Group by day when sorted by date" checked={prefs.group ?? true} onChange={(group) => prefer({ group })} />
        </fieldset>
        <SheetActions>
          <Button variant="primary" onClick={() => setSheet(undefined)}>Done</Button>
        </SheetActions>
      </Sheet>
    </>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
      <input type="checkbox" className="size-4 accent-(--primary)" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

/** A draft of the filters, applied in one step so that the table loads once. */
function Filters({ view, data, categories, apply }: { view: BookingsView; data: BookingsPage; categories: Category[]; apply: (change: Partial<BookingsView>) => void }) {
  const [draft, setDraft] = useState({ dir: view.dir, cats: view.cats, accts: view.accts, min: view.min, max: view.max });
  const flip = (list: string[], v: string, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        apply(draft);
      }}
    >
      <Field label="Direction">
        <Select value={draft.dir} onChange={(e) => setDraft({ ...draft, dir: e.target.value as BookingsView["dir"] })}>
          <option value="">All</option>
          <option value="in">Money in</option>
          <option value="out">Money out</option>
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="From CHF">
          <Input inputMode="decimal" autoComplete="off" value={draft.min} onChange={(e) => setDraft({ ...draft, min: e.target.value })} />
        </Field>
        <Field label="Up to CHF">
          <Input inputMode="decimal" autoComplete="off" value={draft.max} onChange={(e) => setDraft({ ...draft, max: e.target.value })} />
        </Field>
      </div>
      {data.accounts.length > 0 && (
        <fieldset>
          <legend className="text-sm font-medium">Account</legend>
          {data.accounts.map((a) => (
            <Check key={a.id} label={accountName(a)} checked={draft.accts.includes(a.id)} onChange={(on) => setDraft({ ...draft, accts: flip(draft.accts, a.id, on) })} />
          ))}
        </fieldset>
      )}
      <fieldset>
        <legend className="text-sm font-medium">Category</legend>
        <div className="grid grid-cols-2 gap-x-2">
          {categories
            .filter((c) => c.parent || draft.cats.includes(c.id))
            .map((c) => (
              <Check key={c.id} label={c.id === UNCATEGORISED ? "Needs a category" : c.parent ? c.name : `All ${c.name}`} checked={draft.cats.includes(c.id)} onChange={(on) => setDraft({ ...draft, cats: flip(draft.cats, c.id, on) })} />
            ))}
        </div>
      </fieldset>
      <SheetActions>
        <Button onClick={() => apply({ dir: "", cats: [], accts: [], min: "", max: "" })}>Clear all</Button>
        <Button variant="primary" type="submit">Show bookings</Button>
      </SheetActions>
    </form>
  );
}
