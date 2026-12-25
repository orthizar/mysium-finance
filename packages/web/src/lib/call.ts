/** Browser-side call to the web app's own /api/v1 proxy. No token here: the proxy adds it on the server. */
export interface CallResult {
  ok: boolean;
  /** null when the network failed. */
  status: number | null;
  /** The server's stable `code`, if it sent one. Its `error` text is never shown. */
  code?: string;
  /** The JSON of a successful answer. */
  data?: unknown;
}

/** The same-origin proxy or the sign-in redirect answered "signed out": a 401, or any redirect (never a success). */
export function isSignedOut(r: { status: number; type?: string; redirected?: boolean }): boolean {
  return r.status === 401 || r.type === "opaqueredirect" || (r.status >= 300 && r.status < 400) || r.redirected === true;
}

export async function call(method: string, path: string, body?: unknown): Promise<CallResult> {
  try {
    const r = await fetch(`/api/v1${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
    });
    if (isSignedOut(r)) return { ok: false, status: 401 };
    let code: string | undefined;
    const data: unknown = r.ok ? await r.json().catch(() => undefined) : undefined;
    if (!r.ok) {
      const j: unknown = await r.json().catch(() => null);
      if (typeof j === "object" && j !== null && typeof (j as { code?: unknown }).code === "string") code = (j as { code: string }).code;
    }
    return { ok: r.ok, status: r.status, code, data };
  } catch {
    return { ok: false, status: null };
  }
}

/** What to say when a small inline write fails: signed out is the one case the person can act on. */
export const saveError = (r: CallResult) =>
  r.status === 401 ? "You are signed out. Reload the page and sign in again." : "Could not save. Try again.";
