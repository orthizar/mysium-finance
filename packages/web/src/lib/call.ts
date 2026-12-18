/** Browser-side call to the web app's own /api/v1 proxy. No token here: the proxy adds it on the server. */
export interface CallResult {
  ok: boolean;
  /** null when the network failed. */
  status: number | null;
  /** The server's stable `code`, if it sent one. Its `error` text is never shown. */
  code?: string;
}

export async function call(method: string, path: string, body?: unknown): Promise<CallResult> {
  try {
    const r = await fetch(`/api/v1${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let code: string | undefined;
    if (!r.ok) {
      const j: unknown = await r.json().catch(() => null);
      if (typeof j === "object" && j !== null && typeof (j as { code?: unknown }).code === "string") code = (j as { code: string }).code;
    }
    return { ok: r.ok, status: r.status, code };
  } catch {
    return { ok: false, status: null };
  }
}
