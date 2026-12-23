import { unstable_rethrow } from "next/navigation";
import { backend } from "@/lib/api";
import { Uploader } from "./uploader";

export const metadata = { title: "Upload" };

/** Names of the household's CSV mappings. Uploading works without them, so a failure only hides the choice. */
async function mappingNames(): Promise<string[]> {
  try {
    const r = await backend("/v1/csv-mappings");
    return r.ok ? ((await r.json()) as { mappings: { name: string }[] }).mappings.map((m) => m.name) : [];
  } catch (e) {
    unstable_rethrow(e); // the sign-in redirect
    return [];
  }
}

export default async function Upload() {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Upload</h1>
      <p className="text-muted-foreground">PostFinance PDFs, a ZIP export, or a photo of a receipt. Files already uploaded are skipped.</p>
      <Uploader mappings={await mappingNames()} />
    </div>
  );
}
