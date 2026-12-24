"use client";
import { useState } from "react";
import { day } from "@/lib/format";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/ui/section";
import { Field, Select } from "@/components/ui/field";

export interface Token {
  id: string;
  name: string;
  /** `upload` adds documents; `events` sends payments from the phone. Neither reads anything. */
  scope: "upload" | "events";
  created_at: string;
  last_used_at: string | null;
}

export function Tokens({ initial }: { initial: Token[] }) {
  const [tokens, setTokens] = useState(initial);
  const [name, setName] = useState("iPhone");
  const [scope, setScope] = useState<Token["scope"]>("upload");
  const [remove, setRemove] = useState(false);
  const [fresh, setFresh] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string>();
  const [doomed, setDoomed] = useState<Token>();
  const [busy, setBusy] = useState(false);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    const r = await fetch("/api/tokens", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, scope }) });
    if (!r.ok) return setError(`Could not create a token (HTTP ${r.status})`);
    const t = (await r.json()) as Token & { token: string };
    setFresh(t.token);
    setCopied(false);
    setTokens([{ id: t.id, name: t.name, scope: t.scope, created_at: t.created_at, last_used_at: null }, ...tokens]);
  }

  async function revoke(id: string) {
    setBusy(true);
    setError(undefined);
    try {
      const r = await fetch(`/api/tokens/${id}${remove ? "?remove=1" : ""}`, { method: "DELETE" });
      if (r.ok) setTokens(tokens.filter((t) => t.id !== id));
      else setError(`Could not revoke (HTTP ${r.status})`);
    } catch {
      setError("Could not revoke: the server could not be reached.");
    } finally {
      setBusy(false);
      setDoomed(undefined);
    }
  }

  async function copy() {
    if (!fresh) return;
    await navigator.clipboard.writeText(fresh);
    setCopied(true);
  }

  return (
    <Section title="Device tokens" className="space-y-3">
      <Field label="The token may">
        <Select value={scope} onChange={(e) => setScope(e.target.value as Token["scope"])}>
          <option value="upload">Upload documents</option>
          <option value="events">Send payments from the phone</option>
        </Select>
      </Field>
      <form onSubmit={create} className="flex gap-2">
        <label htmlFor="token-name" className="sr-only">
          Device name
        </label>
        <input
          id="token-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-input bg-card px-3 text-base"
        />
        <Button type="submit" variant="primary">
          Create
        </Button>
      </form>
      {fresh && (
        <div role="status" className="space-y-2 rounded-lg bg-muted p-3">
          <p className="text-sm">Copy this now. It will not be shown again.</p>
          <code className="block break-all text-sm">{fresh}</code>
          <Button onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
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
                {t.scope === "events" ? "Payments" : "Uploads"} · created {day(t.created_at)} · {t.last_used_at ? `last used ${day(t.last_used_at)}` : "never used"}
              </p>
            </div>
            <Button variant="ghost" onClick={() => { setRemove(false); setDoomed(t); }} className="text-critical-ink!">
              Revoke<span className="sr-only"> {t.name}</span>
            </Button>
          </li>
        ))}
        {!tokens.length && <li className="py-3 text-sm text-muted-foreground">No tokens yet.</li>}
      </ul>
      <ConfirmDialog open={!!doomed} busy={busy} danger title="Revoke this token?" confirmLabel="Revoke" onConfirm={() => doomed && revoke(doomed.id)} onCancel={() => setDoomed(undefined)}>
        <p>The shortcut on the device “{doomed?.name}” stops working.</p>
        {doomed?.scope === "events" && (
          <label className="flex min-h-11 cursor-pointer items-center gap-2">
            <input type="checkbox" className="size-4 accent-(--primary)" checked={remove} onChange={(e) => setRemove(e.target.checked)} />
            Also remove every payment it sent
          </label>
        )}
      </ConfirmDialog>
    </Section>
  );
}
