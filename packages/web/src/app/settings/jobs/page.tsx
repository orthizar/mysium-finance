import Link from "next/link";
import { Page, PageHeader } from "@/components/ui/page";
import { backendJson } from "@/lib/api";
import type { JobList } from "@/lib/jobs";
import { Jobs } from "./list";

export const metadata = { title: "Jobs" };

export default async function JobsPage() {
  const initial = await backendJson<JobList>("/v1/jobs");
  return (
    <Page className="max-w-2xl">
      <PageHeader
        title="Jobs"
        above={
          <Link href="/settings" className="inline-flex min-h-11 items-center text-sm text-brand-ink">
            ← Settings
          </Link>
        }
      />
      <Jobs initial={initial} />
    </Page>
  );
}
