import Link from "next/link";
import { backend } from "@/lib/api";
import type { Mapping } from "@/lib/csv-mapping";
import { MappingForm } from "./mapping-form";
import { MappingList } from "./mapping-list";

export const metadata = { title: "CSV mappings" };

export default async function CsvMappings({ searchParams }: { searchParams: Promise<{ edit?: string; new?: string }> }) {
  const { edit, new: fresh } = await searchParams;
  const r = await backend("/v1/csv-mappings");
  const mappings = r.ok ? ((await r.json()) as { mappings: Mapping[] }).mappings : null;
  const editing = mappings?.find((m) => m.name === edit);
  const form = mappings && (editing || fresh !== undefined);
  return (
    <div className="space-y-4">
      <div>
        <Link href={form ? "/settings/csv" : "/settings"} className="inline-flex min-h-11 items-center text-sm text-brand-ink underline">
          {form ? "CSV mappings" : "Settings"}
        </Link>
        <h1 className="text-2xl font-semibold">{editing ? "Edit CSV mapping" : form ? "New CSV mapping" : "CSV mappings"}</h1>
      </div>
      {!mappings ? (
        <p role="alert" className="rounded-xl border border-border bg-card p-4 text-sm">
          The mappings could not be loaded (error {r.status}). Reload the page in a moment.
        </p>
      ) : form ? (
        <MappingForm key={editing?.name ?? ""} initial={editing} taken={mappings.map((m) => m.name)} />
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            A mapping tells the importer how to read one bank’s CSV export of one account. The export needs a running balance column and the
            opening and closing balance, so that every upload can be checked against its own totals. Everyone in your household shares these.
          </p>
          <Link href="/settings/csv?new" className="inline-flex min-h-11 items-center rounded-lg bg-primary px-4 font-medium text-primary-foreground">
            New mapping
          </Link>
          <MappingList mappings={mappings} />
        </>
      )}
    </div>
  );
}
