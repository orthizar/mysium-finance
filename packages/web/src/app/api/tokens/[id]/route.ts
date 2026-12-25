import { apiBackend } from "@/lib/api";

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await apiBackend(req, `/v1/tokens/${encodeURIComponent((await params).id)}${new URL(req.url).search}`, { method: "DELETE" });
  return new Response(r.body, { status: r.status, headers: { "content-type": "application/json" } });
}
