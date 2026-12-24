import Link from "next/link";
import { day } from "@/lib/format";
import { Section } from "@/components/ui/section";

type Doc = { id: string; name: string };
/** `storage` of /v1/status, sent to household admins only. Null before the first run. */
export interface StorageReport {
  checkedAt: string;
  missing: Doc[];
  corrupt: Doc[];
  unchecked: Doc[];
}

const FINDINGS = [
  ["missing", "Original missing"],
  ["corrupt", "Original damaged"],
  ["unchecked", "Could not be checked"],
] as const;

export function StorageCheck({ report }: { report: StorageReport | null }) {
  const found = report ? FINDINGS.filter(([key]) => report[key].length) : [];
  return (
    <Section title="Stored documents" className="space-y-2 text-sm">
      <p className="text-muted-foreground">
        Once a week the server looks for each uploaded original and reads a sample back. Only documents you can see are listed.
      </p>
      {!report ? (
        <p>No check has run yet.</p>
      ) : (
        <p>
          Last check {day(report.checkedAt)}: {found.length ? "there are problems." : "no problems found in your documents."}
        </p>
      )}
      {report &&
        found.map(([key, label]) => (
          <div key={key}>
            <h3 className="font-medium text-critical-ink">{label}</h3>
            <ul>
              {report[key].map((d) => (
                <li key={d.id}>
                  <Link href={`/documents/${d.id}`} className="inline-flex min-h-11 items-center break-all text-brand-ink underline">
                    {d.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      {found.length > 0 && <p>Ask whoever runs the server to restore the originals from a backup.</p>}
    </Section>
  );
}
