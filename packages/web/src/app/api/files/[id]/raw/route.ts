import { backend } from "@/lib/api";

/** Types the browser may render inline: the PDF viewer and the receipt image. */
const INLINE = new Set(["application/pdf", "image/jpeg", "image/png", "image/heic", "image/webp"]);

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await backend(`/v1/files/${encodeURIComponent((await params).id)}/raw`);
  const type = r.headers.get("content-type") ?? "application/octet-stream";
  const headers: Record<string, string> = { "content-type": type, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" };
  // Anything else (camt.053 XML, say) is a download in a sandbox, never a page on this origin.
  if (!INLINE.has(type.split(";")[0]!.trim().toLowerCase())) {
    headers["content-disposition"] = r.headers.get("content-disposition") ?? "attachment";
    headers["content-security-policy"] = "sandbox";
  }
  return new Response(r.body, { status: r.status, headers });
}
