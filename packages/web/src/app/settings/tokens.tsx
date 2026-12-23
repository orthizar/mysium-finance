"use client";
import { useState } from "react";
import { day } from "@/lib/format";

export interface Token {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

export function Tokens({ initial }: { initial: Token[] }) {
  const [tokens, setTokens] = useState(initial);
  const [name, setName] = useState("iPhone");
  const [fresh, setFresh] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    const r = await fetch("/api/tokens", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
    if (!r.ok) return setError(`Could not create a token (HTTP ${r.status})`);
    const t = (await r.json()) as Token & { token: string };
    setFresh(t.token);
    setCopied(false);
    setTokens([{ id: t.id, name: t.name, created_at: t.created_at, last_used_at: null }, ...tokens]);
  }

  async function revoke(id: string) {
    if (!confirm("Revoke this token? The shortcut on that device stops working.")) return;
    const r = await fetch(`/api/tokens/${id}`, { method: "DELETE" });
    if (r.ok) setTokens(tokens.filter((t) => t.id !== id));
    else setError(`Could not revoke (HTTP ${r.status})`);
  }

  async function copy() {
    if (!fresh) return;
    await navigator.clipboard.writeText(fresh);
    setCopied(true);
  }

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <h2 className="font-medium">Upload tokens</h2>
      <form onSubmit={create} className="flex gap-2">
        <label htmlFor="token-name" className="sr-only">
          Device name
        </label>
        <input
          id="token-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-base"
        />
        <button className="min-h-11 rounded-lg bg-primary px-4 font-medium text-primary-foreground">Create</button>
      </form>
      {fresh && (
        <div role="status" className="space-y-2 rounded-lg bg-muted p-3">
          <p className="text-sm">Copy this now. It will not be shown again.</p>
          <code className="block break-all text-sm">{fresh}</code>
          <button type="button" onClick={copy} className="min-h-11 rounded-lg border border-border px-4 text-sm">
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-critical-ink">
          {error}
        </p>
      )}
      <ul className="divide-y divide-border">
        {tokens.map((t) => (
          <li key={t.id} className="flex items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{t.name}</p>
              <p className="text-xs text-muted-foreground">
                Created {day(t.created_at)} · {t.last_used_at ? `last used ${day(t.last_used_at)}` : "never used"}
              </p>
            </div>
            <button type="button" onClick={() => revoke(t.id)} className="min-h-11 rounded-lg px-3 text-sm text-critical-ink">
              Revoke
            </button>
          </li>
        ))}
        {!tokens.length && <li className="py-3 text-sm text-muted-foreground">No tokens yet.</li>}
      </ul>
    </section>
  );
}
