import { apiBackend } from "@/lib/api";

/** Upload proxy: the browser posts multipart here; the backend stores and queues. */
export async function POST(req: Request) {
  const r = await apiBackend(req, "/v1/files", { method: "POST", body: await req.formData() });
  return new Response(r.body, { status: r.status, headers: { "content-type": "application/json" } });
}
