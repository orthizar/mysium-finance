"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { StatusChip, type FileRow } from "@/components/doc-meta";
import { PrivateBadge } from "@/components/private-badge";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Section } from "@/components/ui/section";
import { cx } from "@/lib/cx";
import { useFlip } from "@/lib/use-flip";
import { fileSize, filterFiles, GROUPS, groupOf, kindLabel, needsAttention, nextSort, sortFiles, toCsv, words, type Filter, type Sort, type SortKey } from "@/lib/documents-table";
import { day } from "@/lib/format";

const COLUMNS: { key: SortKey; label: string; right?: boolean; hideable?: boolean }[] = [
  { key: "name", label: "Name" },
  { key: "kind", label: "Kind", hideable: true },
  { key: "status", label: "Status" },
  { key: "period", label: "Period", hideable: true },
  { key: "uploaded", label: "Uploaded", hideable: true },
  { key: "read", label: "Read", right: true, hideable: true },
  { key: "size", label: "Size", right: true, hideable: true },
];

const ICON: Record<string, string> = {
  Bank: "M3 10l9-6 9 6M5 10v8m5-8v8m4-8v8m5-8v8M3 21h18",
  Receipt: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6",
  Income: "M3 7h18v10H3zM12 14a2 2 0 100-4 2 2 0 000 4z",
  Tax: "M6 18L18 6M8 9a1 1 0 100-2 1 1 0 000 2zm8 8a1 1 0 100-2 1 1 0 000 2z",
  Other: "M7 3h7l5 5v13H7zM14 3v5h5",
};

/** The search words marked in a text. */
function Marked({ text, find }: { text: string; find: string[] }) {
  if (!find.length) return text;
  const escaped = find.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text.split(new RegExp(`(${escaped.join("|")})`, "gi")).map((part, i) =>
    i % 2 ? (
      <mark key={i} className="rounded-sm bg-signal/30 text-foreground">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

function Segments<T extends string | undefined>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1">
      {options.map(([v, text]) => (
        <Button key={text} aria-pressed={value === v} onClick={() => onChange(v)} className="aria-pressed:border-signal/50 aria-pressed:bg-signal/20">
          {text}
        </Button>
      ))}
    </div>
  );
}

const CHECK = "flex size-11 cursor-pointer items-center justify-center";

export function DocumentsTable({ files, attention }: { files: FileRow[]; attention: boolean }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<Filter["status"]>(attention ? "attention" : undefined);
  const [group, setGroup] = useState<Filter["group"]>();
  const [sort, setSort] = useState<Sort[]>([{ key: "period", dir: -1 }]);
  const [size, setSize] = useState(25);
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [hidden, setHidden] = useState<ReadonlySet<SortKey>>(new Set());
  const [dense, setDense] = useState(false);
  const [current, setCurrent] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTableSectionElement>(null);

  const find = words(query);
  useFlip(body, JSON.stringify(sort));
  const rows = useMemo(() => sortFiles(filterFiles(files, { words: words(query), status, group }), sort), [files, query, status, group, sort]);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(page, pages - 1);
  const shown = rows.slice(at * size, (at + 1) * size);
  const focusRow = Math.min(current, shown.length - 1);
  const selected = files.filter((f) => picked.has(f.id));
  const all = shown.length > 0 && shown.every((f) => picked.has(f.id));
  const some = !all && shown.some((f) => picked.has(f.id));
  const columns = COLUMNS.filter((c) => !hidden.has(c.key));
  const groups = GROUPS.filter((g) => files.some((f) => groupOf(f.kind) === g));

  // A file being parsed changes on its own: look again.
  const parsing = files.some((f) => f.job === "queued" || f.job === "running");
  useEffect(() => {
    if (!parsing) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [parsing, router]);

  // "/" goes to the search from anywhere on the page but a field or a dialog.
  useEffect(() => {
    const slash = (e: KeyboardEvent) => {
      if (e.key !== "/" || (e.target as HTMLElement).closest("input, select, textarea, dialog")) return;
      e.preventDefault();
      search.current?.focus();
    };
    addEventListener("keydown", slash);
    return () => removeEventListener("keydown", slash);
  }, []);

  /** A new filter starts on the first page with nothing selected. */
  const rescope = () => {
    setPage(0);
    setCurrent(0);
    setPicked(new Set());
  };
  const clear = () => {
    setQuery("");
    setStatus(undefined);
    setGroup(undefined);
    rescope();
  };
  const toggle = (ids: string[], on: boolean) =>
    setPicked((old) => {
      const next = new Set(old);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const rowKeys = (e: React.KeyboardEvent<HTMLTableRowElement>, i: number, f: FileRow) => {
    if (e.target !== e.currentTarget) return; // a control in the row has its own keys
    const to = ({ ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: shown.length - 1 } as Record<string, number>)[e.key];
    if (to !== undefined) {
      e.preventDefault();
      body.current?.querySelectorAll<HTMLTableRowElement>("tr")[to]?.focus();
    } else if (e.key === " ") {
      e.preventDefault();
      toggle([f.id], !picked.has(f.id));
    } else if (e.key === "Enter") router.push(`/documents/${f.id}`);
    else if (e.key === "Escape") setPicked(new Set());
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([toCsv(selected.length ? selected : rows)], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href: url, download: "documents.csv" }).click();
    URL.revokeObjectURL(url);
  };

  if (!files.length)
    return (
      <Section>
        <Empty title="No documents yet">Use Upload to add a statement, a card bill or a photo of a receipt.</Empty>
      </Section>
    );

  // The first two columns stay put while the rest scrolls sideways on a phone.
  const pin = ["sticky left-0 w-11 bg-popover", "sticky left-11 bg-popover"];
  const cellClass = cx("border-t border-border px-3", dense ? "h-10 py-0" : "h-14 py-2");

  const value = (f: FileRow, key: SortKey) => {
    switch (key) {
      case "name":
        return (
          <div className="flex min-w-0 items-center gap-2">
            <svg aria-hidden viewBox="0 0 24 24" className="size-5 shrink-0 text-muted-foreground max-sm:hidden" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
              <path d={ICON[groupOf(f.kind)]} />
            </svg>
            <div className="w-28 min-w-0 sm:w-56">
              <Link href={`/documents/${f.id}`} tabIndex={-1} className="relative block font-medium hover:underline after:absolute after:inset-x-0 after:-inset-y-3">
                <span className="block truncate"><Marked text={f.name} find={find} /></span>
              </Link>
              {!dense && (f.summary?.ocr || f.error) && <p className="truncate text-xs text-muted-foreground">{f.error ?? "Scan"}</p>}
              {f.private && <PrivateBadge />}
            </div>
          </div>
        );
      case "kind":
        return <Marked text={kindLabel(f.kind)} find={find} />;
      case "status":
        return <StatusChip f={f} />;
      case "period":
        return f.summary?.periodEnd ? `${day(f.summary.periodStart ?? f.summary.periodEnd)}–${day(f.summary.periodEnd)}` : "–";
      case "uploaded":
        return f.uploaded_at ? day(f.uploaded_at) : "–";
      case "read":
        return f.summary?.count ? `${f.summary.count} ${f.summary.count === 1 ? "booking" : "bookings"}` : "–";
      case "size":
        return fileSize(f.size);
    }
  };

  return (
    <Section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={search}
          type="search"
          aria-label="Search documents"
          placeholder="Search name, kind, status…"
          value={query}
          onChange={(e) => (setQuery(e.target.value), rescope())}
          onKeyDown={(e) => e.key === "Escape" && (setQuery(""), rescope())}
          className="min-h-11 min-w-0 flex-1 basis-56 rounded-lg border border-input bg-card px-3 text-base"
        />
        <Segments
          label="Status"
          value={status}
          onChange={(v) => (setStatus(v), rescope())}
          options={[
            [undefined, "All"],
            ["attention", `Needs review ${files.filter(needsAttention).length}`],
            ["Reconciled", "Reconciled"],
            ["Kept", "Kept"],
          ]}
        />
      </div>
      <div className="flex flex-wrap items-start gap-2">
        {groups.length > 1 && <Segments label="Kind" value={group} onChange={(v) => (setGroup(v), rescope())} options={[[undefined, "All kinds"], ...groups.map((g) => [g, g] as [typeof g, string])]} />}
        <details className="relative ml-auto" onKeyDown={(e) => e.key === "Escape" && ((e.currentTarget.open = false), e.currentTarget.querySelector("summary")?.focus())}>
          <summary className="flex min-h-11 cursor-pointer items-center rounded-lg border border-input bg-secondary px-4 text-sm font-medium">View</summary>
          <fieldset className="absolute right-0 z-10 mt-1 w-48 rounded-lg border border-input bg-popover p-2 text-sm">
            <legend className="sr-only">Table view</legend>
            <label className="flex min-h-11 items-center gap-3">
              <input type="checkbox" checked={dense} onChange={(e) => setDense(e.target.checked)} className="size-5" />
              Compact rows
            </label>
            {COLUMNS.filter((c) => c.hideable).map((c) => (
              <label key={c.key} className="flex min-h-11 items-center gap-3">
                <input
                  type="checkbox"
                  checked={!hidden.has(c.key)}
                  onChange={(e) => setHidden((old) => new Set(e.target.checked ? [...old].filter((k) => k !== c.key) : [...old, c.key]))}
                  className="size-5"
                />
                {c.label}
              </label>
            ))}
          </fieldset>
        </details>
      </div>
      <div className="flex min-h-11 flex-wrap items-center gap-2 text-sm">
        <p role="status" className="text-muted-foreground">
          {rows.length} {rows.length === 1 ? "document" : "documents"}
          {selected.length > 0 && ` · ${selected.length} selected`}
        </p>
        {selected.length > 0 && selected.length < rows.length && <Button onClick={() => toggle(rows.map((f) => f.id), true)}>Select all {rows.length}</Button>}
        {selected.length > 0 && <Button onClick={() => setPicked(new Set())}>Clear selection</Button>}
        {rows.length > 0 && (
          <Button onClick={download} className="ml-auto">
            {selected.length ? "Export selection" : "Export CSV"}
          </Button>
        )}
      </div>
      {!rows.length ? (
        <Empty title="No document matches" action={<Button onClick={clear}>Clear filters</Button>} />
      ) : (
        <>
          <div className="max-h-[70dvh] overflow-auto overscroll-x-contain rounded-lg border border-border">
            <table className="w-full border-separate border-spacing-0 text-sm">
              <caption className="sr-only">Documents. Arrow keys move between rows, Space selects, Enter opens, slash searches. Shift-click a header to sort by a second column.</caption>
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th scope="col" className={cx("top-0 z-[3]", pin[0])}>
                    <label className={CHECK}>
                      <input
                        type="checkbox"
                        aria-label="Select all on this page"
                        checked={all}
                        ref={(el) => void (el && (el.indeterminate = some))}
                        onChange={(e) =>
                          toggle(
                            shown.map((f) => f.id),
                            e.target.checked,
                          )
                        }
                        className="size-5"
                      />
                    </label>
                  </th>
                  {columns.map((c, i) => {
                    const n = sort.findIndex((s) => s.key === c.key);
                    const dir = sort[n]?.dir;
                    return (
                      <th key={c.key} scope="col" aria-sort={dir ? (dir > 0 ? "ascending" : "descending") : "none"} className={cx("top-0 bg-popover font-medium", i === 0 ? cx("z-[3]", pin[1]) : "sticky z-[2]", c.right && "text-right")}>
                        <button type="button" onClick={(e) => (setSort(nextSort(sort, c.key, e.shiftKey)), setPage(0))} className={cx("inline-flex min-h-11 w-full items-center gap-1 px-3 whitespace-nowrap hover:bg-muted", c.right && "justify-end")}>
                          {c.label}
                          <span aria-hidden>{dir ? (dir > 0 ? "↑" : "↓") : "↕"}</span>
                          {dir && sort.length > 1 && <sup>{n + 1}</sup>}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody ref={body}>
                {shown.map((f, i) => (
                  <tr
                    key={f.id}
                    data-flip={f.id}
                    tabIndex={i === focusRow ? 0 : -1}
                    aria-selected={picked.has(f.id)}
                    onFocus={() => setCurrent(i)}
                    onKeyDown={(e) => rowKeys(e, i, f)}
                    onClick={(e) => !(e.target as HTMLElement).closest("a, input, label") && router.push(`/documents/${f.id}`)}
                    className="group cursor-pointer -outline-offset-2"
                  >
                    <td className={cx("z-[1] border-t border-border", pin[0], picked.has(f.id) && "shadow-[inset_3px_0_0_var(--chart-1)]")}>
                      <label className={CHECK}>
                        <input type="checkbox" tabIndex={-1} aria-label={`Select ${f.name}`} checked={picked.has(f.id)} onChange={(e) => toggle([f.id], e.target.checked)} className="size-5" />
                      </label>
                    </td>
                    {columns.map((c, n) => (
                      <td key={c.key} className={cx(cellClass, n === 0 ? cx("z-[1]", pin[1]) : "whitespace-nowrap group-hover:bg-muted", c.right && "text-right tabular-nums")}>
                        {value(f, c.key)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <label className="flex items-center gap-2">
              Rows per page
              <select value={size} onChange={(e) => (setSize(Number(e.target.value)), setPage(0))} className="min-h-11 rounded-lg border border-input bg-card px-2 text-base">
                {[25, 50, 100].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
            <div className="flex items-center gap-2">
              <span className="tabular-nums">
                {at * size + 1}–{Math.min(rows.length, (at + 1) * size)} of {rows.length}
              </span>
              <Button size="icon" aria-label="Previous page" disabled={at === 0} onClick={() => setPage(at - 1)}>
                <span aria-hidden>‹</span>
              </Button>
              <Button size="icon" aria-label="Next page" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>
                <span aria-hidden>›</span>
              </Button>
            </div>
          </div>
        </>
      )}
    </Section>
  );
}
