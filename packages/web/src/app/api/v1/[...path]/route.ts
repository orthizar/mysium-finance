import { apiBackend } from "@/lib/api";
import { relayHeaders } from "@/lib/relay";

/** Same-origin proxy for client-side mutations; the backend token stays on the server. */
async function proxy(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const url = new URL(req.url);
  const r = await apiBackend(req, `/v1/${path.map(encodeURIComponent).join("/")}${url.search}`, async () => ({
    method: req.method,
    headers: { "content-type": req.headers.get("content-type") ?? "application/json" },
    body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.text(),
  }));
  return new Response(r.body, { status: r.status, headers: relayHeaders(r.headers) });
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };
