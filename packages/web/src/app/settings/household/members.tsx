"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { call } from "@/lib/call";
import { SIGN_IN_AGAIN, errorMessage, memberActions, type Household, type Member, type Op, type Role } from "@/lib/household";

export function Members({ household }: { household: Household }) {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [newRole, setNewRole] = useState<Role>("member");
  const [error, setError] = useState<string>();
  const [signedOut, setSignedOut] = useState(false);
  const [done, setDone] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Member>();
  const isAdmin = household.role === "admin";

  async function run(op: Op, method: string, path: string, body?: unknown, success?: string) {
    setBusy(true);
    setError(undefined);
    setSignedOut(false);
    setDone(undefined);
    const r = await call(method, path, body);
    setBusy(false);
    if (!r.ok) {
      setError(errorMessage(op, r.status, r.code));
      setSignedOut(r.status === 401);
      return false;
    }
    setDone(success);
    router.refresh();
    return true;
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const name = username.trim();
    if (!name) return setError(errorMessage("add", 400));
    if (await run("add", "POST", "/household/members", { username: name, role: newRole }, `${name} was added.`)) setUsername("");
  }

  async function confirmed() {
    const m = confirm;
    if (!m) return;
    const op: Op = m.isMe ? "leave" : "remove";
    const ok = await run(op, "DELETE", `/household/members/${encodeURIComponent(m.userId)}`, undefined, m.isMe ? "You left the household." : `${m.username} was removed.`);
    setConfirm(undefined);
    if (ok && m.isMe) router.replace("/");
  }

  return (
    <div className="space-y-4">
      {done && (
        <p role="status" className="rounded-lg bg-good/15 p-3 text-sm">
          {done}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-critical/15 p-3 text-sm">
          {error}
          {signedOut && (
            <>
              {" "}
              <a href="/signin" className="underline">
                {SIGN_IN_AGAIN}
              </a>
            </>
          )}
        </p>
      )}

      <section className="space-y-3 rounded-xl border border-border bg-card p-4">
        <h2 className="font-medium">Members</h2>
        <ul className="divide-y divide-border">
          {household.members.map((m) => {
            const a = memberActions(household, m);
            return (
              <li key={m.userId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
                <div className="min-w-0 flex-1 basis-40">
                  <p className="truncate font-medium">
                    {m.displayName || m.username}
                    {m.isMe && <span className="ml-2 rounded-full border border-border px-2 py-0.5 text-xs font-normal text-muted-foreground">You</span>}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {m.displayName ? `${m.username} · ` : ""}
                    {m.role === "admin" ? "Admin" : "Member"}
                  </p>
                  {a.note && <p className="mt-1 text-xs text-muted-foreground">{a.note}</p>}
                </div>
                <div className="flex flex-wrap gap-1">
                  {a.canChangeRole && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run("role", "PATCH", `/household/members/${encodeURIComponent(m.userId)}`, { role: m.role === "admin" ? "member" : "admin" }, `${m.username} is now ${m.role === "admin" ? "a member" : "an admin"}.`)}
                      className="min-h-11 rounded-lg border border-border px-3 text-sm disabled:opacity-60"
                    >
                      {m.role === "admin" ? "Make member" : "Make admin"}
                      <span className="sr-only"> for {m.username}</span>
                    </button>
                  )}
                  {a.canRemove && (
                    <button type="button" disabled={busy} onClick={() => setConfirm(m)} className="min-h-11 rounded-lg px-3 text-sm text-critical-ink disabled:opacity-60">
                      Remove<span className="sr-only"> {m.username}</span>
                    </button>
                  )}
                  {a.canLeave && (
                    <button type="button" disabled={busy} onClick={() => setConfirm(m)} className="min-h-11 rounded-lg px-3 text-sm text-critical-ink disabled:opacity-60">
                      Leave household
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      {isAdmin ? (
        <section className="space-y-3 rounded-xl border border-border bg-card p-4">
          <h2 className="font-medium">Add a member</h2>
          <p className="text-sm text-muted-foreground">
            Type the exact username. Capital letters count. The person must have signed in to Finance at least once.
          </p>
          <form onSubmit={add} className="space-y-3">
            <div>
              <label htmlFor="member-username" className="text-sm font-medium">
                Username
              </label>
              <input
                id="member-username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                maxLength={200}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                className="mt-1 min-h-11 w-full rounded-lg border border-input bg-background px-3 text-base"
              />
            </div>
            <div>
              <label htmlFor="member-role" className="text-sm font-medium">
                Role
              </label>
              <select
                id="member-role"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as Role)}
                className="mt-1 min-h-11 w-full rounded-lg border border-input bg-background px-3 text-base"
              >
                <option value="member">Member: sees shared accounts</option>
                <option value="admin">Admin: can also manage people and make accounts private</option>
              </select>
            </div>
            <button disabled={busy} className="min-h-11 rounded-lg bg-primary px-4 font-medium text-primary-foreground disabled:opacity-60">
              {busy ? "Adding…" : "Add member"}
            </button>
          </form>
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">Only admins can add or remove people.</p>
      )}

      <ConfirmDialog
        open={!!confirm}
        busy={busy}
        danger
        title={confirm?.isMe ? "Leave this household?" : `Remove ${confirm?.username ?? "this member"}?`}
        confirmLabel={confirm?.isMe ? "Leave household" : "Remove"}
        onConfirm={confirmed}
        onCancel={() => setConfirm(undefined)}
      >
        {confirm?.isMe ? (
          <>
            <p>You will no longer see this household&apos;s shared accounts, transactions and documents, and your upload tokens stop working.</p>
            <p>Your private accounts stay in the household but nobody else can read them. They come back if you are added again.</p>
          </>
        ) : (
          <>
            <p>They will no longer see the shared accounts, transactions and documents, and their upload tokens stop working.</p>
            <p>Their private accounts stay in the household but nobody else can read them, not even an admin. They come back if you add them again.</p>
          </>
        )}
      </ConfirmDialog>
    </div>
  );
}
