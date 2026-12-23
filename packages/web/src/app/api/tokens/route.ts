import { apiBackend } from "@/lib/api";

export async function POST(req: Request) {
  const r = await apiBackend(req, "/v1/tokens", async () => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: await req.text(),
  }));
  return new Response(r.body, { status: r.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
