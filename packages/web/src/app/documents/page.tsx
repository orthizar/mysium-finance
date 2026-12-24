import Link from "next/link";
import { backendJson } from "@/lib/api";
import type { FileRow } from "@/components/doc-meta";
import { Page, PageHeader } from "@/components/ui/page";
import { isPrivate } from "@/lib/household";
import { needsAttention } from "@/lib/documents-table";
import { ReadScans } from "./read-scans";
import { DocumentsTable } from "./table";

export const metadata = { title: "Documents" };

export default async function Documents({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const { show } = await searchParams;
  const { files } = await backendJson<{ files: FileRow[] }>("/v1/files");
  const rows = files.map((f) => ({ ...f, private: isPrivate(f) }));
  return (
    <Page>
      <PageHeader title="Documents">
        <Link href="/settings/accounts" className="inline-flex min-h-11 items-center text-sm text-brand-ink underline">
          Accounts
        </Link>
      </PageHeader>
      {files.some(needsAttention) && <ReadScans />}
      <DocumentsTable key={show ?? ""} files={rows} attention={show === "review"} />
    </Page>
  );
}
