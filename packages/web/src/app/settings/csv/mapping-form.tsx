"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { call, isSignedOut } from "@/lib/call";
import {
  anchorChoices,
  columnChoices,
  count,
  emptyForm,
  formErrors,
  toBase64,
  toForm,
  toMapping,
  type Cell,
  type Column,
  type FieldErrors,
  type Form,
  type Mapping,
  type Preview,
  type TestResult,
} from "@/lib/csv-mapping";
import { day, money } from "@/lib/format";
import { buttonClass } from "@/components/ui/button";

const MAX_BYTES = 5 * 1024 * 1024;
const control = "min-h-11 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-base text-foreground aria-[invalid=true]:border-critical";
const card = "glass space-y-3 p-4 md:p-5";
const SIGNED_OUT = "You are signed out. Reload the page and sign in again.";

async function post(body: object): Promise<Preview | { failed: string }> {
  try {
    const r = await fetch("/api/v1/csv-mappings/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), redirect: "manual" });
    if (isSignedOut(r)) return { failed: SIGNED_OUT };
    if (r.status === 413) return { failed: "The file is larger than 5 MB." };
    if (!r.ok) return { failed: `The sample could not be read (error ${r.status}). Try again.` };
    return (await r.json()) as Preview;
  } catch {
    return { failed: "The server could not be reached. Check your connection and try again." };
  }
}

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: (props: { id: string; "aria-invalid": boolean; "aria-describedby"?: string }) => React.ReactNode }) {
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children({ id, "aria-invalid": !!error, "aria-describedby": describedBy })}
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-sm text-critical">
          {error}
        </p>
      )}
    </div>
  );
}

/** A select over values that are not strings (columns, cells). The current value stays selectable without a sample. */
function Pick<T extends Column | Cell>({ value, choices, onChange, empty, ...props }: { value: T | null; choices: { value: T; label: string }[]; onChange: (v: T | null) => void; empty: string; id: string }) {
  const key = (v: T) => JSON.stringify(typeof v === "object" ? [v.line, v.column] : v);
  const known = value === null || choices.some((c) => key(c.value) === key(value));
  const current = (v: Column | Cell): string =>
    typeof v === "object" ? `Line ${v.line < 0 ? `${-v.line} from the end` : v.line + 1}, column ${v.column + 1}` : typeof v === "number" ? `Column ${v + 1}` : v;
  return (
    <select {...props} className={control} value={value === null ? "" : key(value)} onChange={(e) => onChange(choices.find((c) => key(c.value) === e.target.value)?.value ?? (e.target.value ? value : null))}>
      <option value="">{empty}</option>
      {!known && <option value={key(value!)}>{current(value!)}</option>}
      {choices.map((c) => (
        <option key={key(c.value)} value={key(c.value)}>
          {c.label}
        </option>
      ))}
    </select>
  );
}

export function MappingForm({ initial, taken }: { initial?: Mapping; taken: string[] }) {
  const router = useRouter();
  const [form, setForm] = useState<Form>(initial ? toForm(initial) : emptyForm);
  const [sample, setSample] = useState<{ name: string; base64: string }>();
  const [preview, setPreview] = useState<Preview>();
  const [result, setResult] = useState<TestResult>();
  const [errors, setErrors] = useState<FieldErrors & { sample?: string }>({});
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState<"test" | "save">();
  const [reading, setReading] = useState(false);
  const [dirty, setDirty] = useState(false);
  const latest = useRef(0); // an older answer must not overwrite a newer one
  const skip = count(form.skipLines);
  const footer = count(form.footerLines);

  // The preview follows the sample, the separator and the preamble and footer, after a pause in typing.
  useEffect(() => {
    if (!sample) return;
    let stale = false;
    setReading(true);
    const timer = setTimeout(async () => {
      const p = await post({ sample: sample.base64, delimiter: form.delimiter, skipLines: skip, footerLines: footer });
      if (stale) return;
      setReading(false);
      setProblem("failed" in p ? p.failed : undefined);
      if (!("failed" in p)) setPreview(p);
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [sample, form.delimiter, skip, footer]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function set(patch: Partial<Form>) {
    latest.current++;
    setForm((f) => ({ ...f, ...patch }));
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !(k in patch))));
    setResult(undefined);
    setDirty(true);
  }

  async function choose(file: File | undefined) {
    if (!file) return;
    setPreview(undefined);
    setSample(undefined);
    setReading(false);
    setResult(undefined);
    setProblem(undefined);
    latest.current++;
    if (file.size > MAX_BYTES) return setErrors((e) => ({ ...e, sample: "The file is larger than 5 MB." }));
    const next = { name: file.name, base64: toBase64(new Uint8Array(await file.arrayBuffer())) };
    setSample(next);
    setErrors((e) => ({ ...e, sample: undefined }));
  }

  async function run(save: boolean) {
    const found: FieldErrors & { sample?: string } = formErrors(form);
    if (!initial && taken.includes(form.name.trim())) found.name = "A mapping with this name exists. Edit that one, or choose another name.";
    if (!sample) found.sample = "Choose a sample export. A mapping is saved only when it reconciles one.";
    setErrors(found);
    setProblem(undefined);
    const first = Object.keys(found)[0];
    if (first) {
      // Wait for the error messages to render, then move to the first field that needs attention, in page order.
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    const turn = ++latest.current;
    setBusy(save ? "save" : "test");
    const mapping = toMapping(form);
    const p = await post({ sample: sample!.base64, delimiter: form.delimiter, skipLines: skip, footerLines: footer, mapping });
    if (turn !== latest.current) return setBusy(undefined);
    if ("failed" in p) {
      setBusy(undefined);
      return setProblem(p.failed);
    }
    setPreview(p);
    setResult(p.result);
    if (!save || !p.result?.reconciled) return setBusy(undefined);
    const r = await call("PUT", "/csv-mappings", mapping);
    setBusy(undefined);
    if (!r.ok) return setProblem(r.status === 401 ? SIGNED_OUT : "The mapping could not be saved. Try again.");
    setDirty(false);
    router.push("/settings/csv");
    router.refresh();
  }

  const columns = columnChoices(preview, skip, form.header);
  const anchors = anchorChoices(preview, skip, footer);

  const column = (k: "date" | "valueDate" | "amount" | "debit" | "credit" | "balance" | "currencyColumn", label: string, hint?: string, optional = false) => (
    <Field id={k} label={label} hint={hint} error={errors[k]}>
      {(p) => <Pick {...p} value={form[k]} choices={columns} onChange={(v) => set({ [k]: v })} empty={optional ? "None" : "Choose a column"} />}
    </Field>
  );
  const anchor = (k: "openingBalance" | "closingBalance" | "accountAnchor" | "currencyAnchor", label: string, hint?: string, empty = "Choose a cell") => (
    <Field id={k} label={label} hint={hint} error={errors[k]}>
      {(p) => <Pick {...p} value={form[k]} choices={anchors} onChange={(v) => set({ [k]: v })} empty={empty} />}
    </Field>
  );
  const select = (k: "currency" | "dateFormat" | "decimal" | "thousands" | "delimiter", label: string, options: [string, string][]) => (
    <Field id={k} label={label}>
      {(p) => (
        <select
          {...p}
          className={control}
          value={form[k]}
          onChange={(e) => set({ [k]: e.target.value })}
        >
          {/* A stored mapping may use a value that is not offered here: keep it. */}
          {!options.some(([v]) => v === form[k]) && <option value={form[k]}>{form[k]}</option>}
          {options.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
  const radios = <K extends "sign" | "order">(k: K, legend: string, options: [Form[K], string][]) => (
    <fieldset>
      <legend className="text-sm font-medium">{legend}</legend>
      {options.map(([v, l]) => (
        <label key={v} className="flex min-h-11 items-center gap-3 text-sm">
          <input type="radio" name={k} checked={form[k] === v} onChange={() => set({ [k]: v })} className="size-5 shrink-0" />
          {l}
        </label>
      ))}
    </fieldset>
  );
  const number = (k: "skipLines" | "footerLines", label: string, hint: string) => (
    <Field id={k} label={label} hint={hint}>
      {(p) => <input {...p} type="number" inputMode="numeric" min={0} step={1} autoComplete="off" className={control} value={form[k]} onChange={(e) => set({ [k]: e.target.value })} />}
    </Field>
  );

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void run(true);
      }}
      className="space-y-4"
    >
      <section className={card} aria-labelledby="s-sample">
        <h2 id="s-sample" className="font-medium">
          1. Sample export
        </h2>
        <Field id="sample" label="CSV file" hint="Read to build and test the mapping. It is not imported or stored." error={errors.sample}>
          {(p) => (
            <input
              {...p}
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => void choose(e.target.files?.[0])}
              className="block min-h-11 w-full text-sm file:mr-3 file:min-h-11 file:rounded-lg file:border file:border-border file:bg-muted file:px-4 file:text-foreground"
            />
          )}
        </Field>
        {select(
          "delimiter",
          "Separator",
          [
            [";", "Semicolon ( ; )"],
            [",", "Comma ( , )"],
            ["\t", "Tab"],
            ["|", "Vertical bar ( | )"],
          ],
        )}
        {preview?.error && (
          <p role="alert" className="text-sm text-critical">
            The file cannot be read: {preview.error}
          </p>
        )}
        {preview && preview.rows.length > 0 && (
          <div role="region" aria-label="Preview of the sample" tabIndex={0} className="max-h-72 overflow-auto rounded-lg border border-border">
            <table className="w-max min-w-full text-xs">
              <caption className="sr-only">First and last lines of the file, with line numbers</caption>
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th scope="col" className="px-2 py-1">
                    Line
                  </th>
                  <th scope="col" className="px-2 py-1" colSpan={40}>
                    Cells
                  </th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.line} className="border-t border-border">
                    <th scope="row" className="px-2 py-1 text-right font-normal text-muted-foreground tabular">
                      {r.line + 1}
                    </th>
                    {r.cells.map((c, i) => (
                      <td key={i} className="max-w-48 truncate px-2 py-1">
                        {c}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={card} aria-labelledby="s-layout">
        <h2 id="s-layout" className="font-medium">
          2. Layout
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {number("skipLines", "Lines before the column names", "Title or balance lines at the top.")}
          {number("footerLines", "Lines after the bookings", "Totals or closing balance at the end.")}
        </div>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" checked={form.header} onChange={(e) => set({ header: e.target.checked, date: null, valueDate: null, text: [], amount: null, debit: null, credit: null, balance: null, currencyColumn: null })} className="size-5 shrink-0" />
          The first line after those holds the column names
        </label>
      </section>

      <section className={card} aria-labelledby="s-columns">
        <h2 id="s-columns" className="font-medium">
          3. Columns
        </h2>
        {!columns.length && <p className="text-sm text-muted-foreground">Choose a sample to list its columns.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          {column("date", "Booking date")}
          {column("valueDate", "Value date (optional)", undefined, true)}
        </div>
        <fieldset aria-describedby={errors.text ? "text-error" : undefined}>
          <legend className="text-sm font-medium">Booking text (one or more)</legend>
          <div className="grid sm:grid-cols-2">
            {[...columns, ...form.text.filter((t) => !columns.some((c) => c.value === t)).map((t) => ({ value: t, label: typeof t === "number" ? `Column ${t + 1}` : t }))].map((c, i) => (
              <label key={String(c.value)} className="flex min-h-11 min-w-0 items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  aria-invalid={i === 0 && !!errors.text}
                  checked={form.text.includes(c.value)}
                  onChange={(e) => set({ text: e.target.checked ? [...form.text, c.value] : form.text.filter((t) => t !== c.value) })}
                  className="size-5 shrink-0"
                />
                <span className="min-w-0 break-words">{c.label}</span>
              </label>
            ))}
          </div>
          {errors.text && (
            <p id="text-error" className="text-sm text-critical">
              {errors.text}
            </p>
          )}
        </fieldset>
        {radios("sign", "Amounts", [
          ["signed", "One column, money out is negative"],
          ["inverted", "One column, money out is positive (some card exports)"],
          ["unsigned", "Separate debit and credit columns"],
        ])}
        {form.sign === "unsigned" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            {column("debit", "Debit (money out)")}
            {column("credit", "Credit (money in)")}
          </div>
        ) : (
          column("amount", "Amount")
        )}
        {column("balance", "Balance after each booking", "Required. Without it nothing checks the bookings.")}
      </section>

      <section className={card} aria-labelledby="s-format">
        <h2 id="s-format" className="font-medium">
          4. Formats
        </h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {select("dateFormat", "Date", ["DD.MM.YYYY", "DD.MM.YY", "YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY", "DD-MM-YYYY"].map((v) => [v, v]))}
          {select("decimal", "Decimal mark", [
            [".", "Dot (1.50)"],
            [",", "Comma (1,50)"],
          ])}
          {select("thousands", "Thousands mark", [
            ["", "None"],
            ["'", "Apostrophe (1'000)"],
            [",", "Comma (1,000)"],
            [".", "Dot (1.000)"],
            [" ", "Space (1 000)"],
          ])}
        </div>
        {radios("order", "Order of the bookings", [
          ["oldest-first", "Oldest first"],
          ["newest-first", "Newest first"],
        ])}
      </section>

      <section className={card} aria-labelledby="s-totals">
        <h2 id="s-totals" className="font-medium">
          5. Totals and account
        </h2>
        <p className="text-sm text-muted-foreground">Pick from the lines before or after the bookings (set in step 2). Uploads are checked against these.</p>
        {anchor("openingBalance", "Opening balance")}
        {anchor("closingBalance", "Closing balance")}
        {anchor("accountAnchor", "Cell naming the account")}
        {select("currency", "Currency of the export", ["CHF", "EUR", "USD", "GBP"].map((v) => [v, v]))}
        <p className="text-sm text-muted-foreground">If the file states its currency, say where: a file in another one is then not booked.</p>
        {anchor("currencyAnchor", "Cell stating the currency (optional)", undefined, "None")}
        {column("currencyColumn", "Column stating the currency (optional)", undefined, true)}
        <Field id="account" label="Account" hint="Must equal that cell, spaces aside, for example the IBAN." error={errors.account}>
          {(p) => <input {...p} name="account" autoComplete="off" spellCheck={false} className={control} value={form.account} onChange={(e) => set({ account: e.target.value })} />}
        </Field>
        {form.accountAnchor && anchors.length > 0 && (
          <button
            type="button"
            onClick={() => {
              const a = form.accountAnchor!;
              const row = preview?.rows.find((r) => r.line === (a.line < 0 ? preview.total + a.line : a.line));
              set({ account: row?.cells[a.column] ?? form.account });
            }}
            className={buttonClass()}
          >
            Use the value from that cell
          </button>
        )}
        <Field id="name" label="Mapping name" hint={initial ? "To rename, create a new mapping and delete this one." : "For example the bank and the account."} error={errors.name}>
          {(p) => <input {...p} name="name" autoComplete="off" maxLength={80} readOnly={!!initial} className={control} value={form.name} onChange={(e) => set({ name: e.target.value })} />}
        </Field>
      </section>

      <div role="status" className="space-y-3">
        {(busy || reading) && <p className="text-sm">{busy ? "Testing…" : "Reading the sample…"}</p>}
        {result && <Result result={result} currency={form.currency} />}
      </div>
      {problem && (
        <p role="alert" className="text-sm text-critical">
          {problem}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!!busy} onClick={() => void run(false)} className={buttonClass()}>
          Test mapping
        </button>
        <button disabled={!!busy} className={buttonClass({ variant: "primary" })}>
          {busy === "save" ? "Saving…" : "Save mapping"}
        </button>
      </div>
    </form>
  );
}

function Result({ result, currency }: { result: TestResult; currency: string }) {
  if (result.problem)
    return (
      <p className={`${card} text-sm`}>
        <strong>Not a valid mapping:</strong> {result.problem}
      </p>
    );
  return (
    <section className={card}>
      <h2 className="font-medium">
        {result.reconciled ? "Reconciles" : "Does not reconcile"}: {result.count} {result.count === 1 ? "booking" : "bookings"} read
      </h2>
      {!result.reconciled && <p className="text-sm text-muted-foreground">Fix the settings above. The mapping is saved only when every check passes.</p>}
      <ul className="space-y-1 text-sm">
        {result.checks.map((c) => (
          <li key={c.name} className="flex gap-2">
            <span className={`shrink-0 font-medium ${c.ok ? "" : "text-critical"}`}>{c.ok ? "Pass" : "Fail"}</span>
            <span className="min-w-0 break-words">
              {c.name}
              {!c.ok && c.unit === "money" && ` (file says ${money(c.expected, false, currency)}, bookings give ${money(c.actual, false, currency)})`}
            </span>
          </li>
        ))}
      </ul>
      {result.txns.length > 0 && (
        <>
          <h3 className="text-sm font-medium">First bookings</h3>
          <ul className="divide-y divide-border text-sm">
            {result.txns.map((t, i) => (
              <li key={i} className="flex gap-3 py-2">
                <span className="shrink-0 text-muted-foreground tabular">{day(t.date)}</span>
                <span className="min-w-0 flex-1 break-words">{t.text}</span>
                <span className="shrink-0 tabular">{money(t.amount, false, currency)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
