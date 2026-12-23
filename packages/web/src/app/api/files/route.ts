import { apiBackend } from "@/lib/api";

/** Upload proxy: the browser posts multipart here; the backend stores and queues. */
export async function POST(req: Request) {
  // formData() buffers the whole body here: refuse what the backend would refuse anyway.
  if (Number(req.headers.get("content-length")) > 201 * 1024 * 1024) return Response.json({ error: "upload too large" }, { status: 413 });
  const r = await apiBackend(req, "/v1/files", async () => ({ method: "POST", body: await req.formData() }));
  return new Response(r.body, { status: r.status, headers: { "content-type": "application/json" } });
}
