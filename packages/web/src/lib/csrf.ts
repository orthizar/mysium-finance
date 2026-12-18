export interface OriginHeaders {
  method: string;
  secFetchSite: string | null;
  origin: string | null;
  /** The host the app is served on: x-forwarded-host if a trusted proxy set it, else host. */
  host: string | null;
}

/**
 * Same-origin check for state-changing requests. GET and HEAD pass. Otherwise a browser's
 * Sec-Fetch-Site decides when present; else Origin's host must equal ours. With neither header
 * the request is refused: every browser sends one of them on a write, so only a script would not.
 */
export function sameOriginAllowed(h: OriginHeaders): boolean {
  if (h.method === "GET" || h.method === "HEAD") return true;
  if (h.secFetchSite !== null) return h.secFetchSite === "same-origin" || h.secFetchSite === "none";
  if (h.origin !== null && h.host) {
    try {
      return new URL(h.origin).host.toLowerCase() === h.host.toLowerCase();
    } catch {
      return false;
    }
  }
  return false;
}

export function checkOrigin(req: Request): Response | null {
  const ok = sameOriginAllowed({
    method: req.method.toUpperCase(),
    secFetchSite: req.headers.get("sec-fetch-site"),
    origin: req.headers.get("origin"),
    host: req.headers.get("x-forwarded-host") ?? req.headers.get("host"),
  });
  return ok ? null : Response.json({ error: "cross-site request refused", code: "forbidden_origin" }, { status: 403 });
}
