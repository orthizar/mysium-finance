import { apiBackend } from "@/lib/api";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await apiBackend(req, `/v1/files/${encodeURIComponent((await params).id)}/reparse`, { method: "POST" });
  return new Response(r.body, { status: r.status, headers: { "content-type": "application/json" } });
}
