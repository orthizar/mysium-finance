import { unstable_rethrow } from "next/navigation";
import { backend } from "@/lib/api";
import { Page, PageHeader } from "@/components/ui/page";
import { Section } from "@/components/ui/section";
import { Uploader } from "@/components/upload/uploader";

export const metadata = { title: "Upload" };

/** Names of the household's CSV mappings. Uploading works without them, so a failure only hides the choice. */
async function mappingNames(): Promise<{ name: string; currency?: string }[]> {
  try {
    const r = await backend("/v1/csv-mappings");
    return r.ok ? ((await r.json()) as { mappings: { name: string; currency?: string }[] }).mappings : [];
  } catch (e) {
    unstable_rethrow(e); // the sign-in redirect
    return [];
  }
}

export default async function Upload() {
  return (
    <Page className="max-w-xl">
      <PageHeader title="Upload" />
      <Section>
        <Uploader mappings={await mappingNames()} />
      </Section>
    </Page>
  );
}
