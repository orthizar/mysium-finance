/** Browser-side call to the web app's own /api/v1 proxy. No token here: the proxy adds it on the server. */
export interface CallResult {
  ok: boolean;
  /** null when the network failed. */
  status: number | null;
  /** The server's short `error` text, if it sent one. */
  error?: string;
}

export async function call(method: string, path: string, body?: unknown): Promise<CallResult> {
  try {
    const r = await fetch(`/api/v1${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let error: string | undefined;
    if (!r.ok) {
      const j: unknown = await r.json().catch(() => null);
      if (typeof j === "object" && j !== null && typeof (j as { error?: unknown }).error === "string") error = (j as { error: string }).error;
    }
    return { ok: r.ok, status: r.status, error };
  } catch {
    return { ok: false, status: null };
  }
}
