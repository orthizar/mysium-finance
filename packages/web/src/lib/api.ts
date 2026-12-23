import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { identityHeaders } from "@/lib/identity";
import { checkOrigin } from "@/lib/csrf";

const BASE = process.env.FINANCE_BACKEND_URL ?? "http://finance-backend:8080";

/** Call the backend as the signed-in user. Server-side only: the token never reaches the browser. */
export async function backend(path: string, init: RequestInit = {}): Promise<Response> {
  const session = await auth();
  if (!session?.username) redirect("/signin");
  const identity = identityHeaders(session);
  if (!identity) return new Response("unauthorized", { status: 401 }); // odd or missing iss/sub: never forwarded
  return fetch(BASE + path, {
    ...init,
    cache: "no-store",
    headers: {
      ...init.headers,
      authorization: `Bearer ${process.env.FINANCE_INTERNAL_TOKEN}`,
      ...identity, // last, so a caller cannot override identity
    },
  });
}

export async function backendJson<T>(path: string): Promise<T> {
  const r = await backend(path);
  if (!r.ok) throw new Error(`backend ${path}: HTTP ${r.status}`);
  return r.json() as Promise<T>;
}

/**
 * For route handlers: refuse cross-site writes, answer 401 JSON (not a redirect) when signed out, else call the backend.
 * A request body goes in as a function, so that it is read only for a request that is let through.
 */
export async function apiBackend(req: Request, path: string, init: RequestInit | (() => Promise<RequestInit>) = {}): Promise<Response> {
  const denied = checkOrigin(req);
  if (denied) return denied;
  if (!(await auth())?.username) return Response.json({ error: "signed out", code: "signed_out" }, { status: 401 });
  return backend(path, typeof init === "function" ? await init() : init);
}
