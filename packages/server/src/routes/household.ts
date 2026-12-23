import type { Context } from "hono";
import { Hono } from "hono";
import type { Env } from "../identity";
import type { ProviderInfo } from "../llm";
import { ctxOf, txOf } from "../scope";
import { fail, raised, type ErrorCode } from "./errors";

type Row = { user_id: string; username: string; display_name: string | null; role: "admin" | "member" };
const member = (r: Row, me: string) => ({ userId: r.user_id, username: r.username, displayName: r.display_name, role: r.role, isMe: r.user_id === me });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = ["admin", "member"];

async function body(c: Context<Env>): Promise<Record<string, unknown> | undefined> {
  try {
    const b = await c.req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Run `fn` in a savepoint of the request's transaction; an error a household function raised becomes
 * its code and leaves the transaction usable.
 */
export async function guarded<T>(c: Context<Env>, fn: (tx: ReturnType<typeof txOf>) => Promise<T>): Promise<{ ok: T } | { code: ErrorCode }> {
  try {
    return { ok: (await txOf(c).savepoint((s) => fn(s as never))) as T };
  } catch (e) {
    const code = raised(e);
    if (!code) throw e;
    return { code };
  }
}

/**
 * Household management. Every write is a security definer function (migration 010) that takes the
 * household from the request context and checks the caller's role itself; this file only maps its
 * answers.
 */
export function householdRoutes(provider: ProviderInfo | null = null) {
  const app = new Hono<Env>();

  app.get("/household", async (c) => {
    const { householdId, userId } = ctxOf(c);
    const r = await guarded(c, async (tx) => ({
      rows: (await tx`select user_id, username, display_name, role from list_household_members()`) as unknown as Row[],
      household: (await tx`select id, name, llm_enabled from households where id = ${householdId}`)[0] as { id: string; name: string; llm_enabled: boolean } | undefined,
      own: (await tx`select llm_enabled from memberships where household_id = ${householdId} and user_id = ${userId}`)[0] as { llm_enabled: boolean } | undefined,
    }));
    if ("code" in r) return fail(c, r.code);
    const mine = r.ok.rows.find((m) => m.user_id === userId);
    if (!r.ok.household || !mine) return fail(c, "not_found");
    return c.json({ id: r.ok.household.id, name: r.ok.household.name, role: mine.role, members: r.ok.rows.map((m) => member(m, userId)), inference: { enabled: r.ok.household.llm_enabled, mine: r.ok.own?.llm_enabled === true, provider } });
  });

  // The opt-ins (RFC 0006): the household's (admins) and each member's own, for their private
  // documents. Turning one on needs a provider, so nobody consents to an address they were never
  // shown; turning it off always works.
  const optIn = (path: string, set: (tx: ReturnType<typeof txOf>, enabled: boolean) => PromiseLike<unknown>) =>
    app.put(path, async (c) => {
      const b = await body(c);
      if (!b || typeof b.enabled !== "boolean") return fail(c, "invalid");
      const enabled = b.enabled;
      if (enabled && !provider) return fail(c, "not_configured");
      const r = await guarded(c, async (tx) => await set(tx, enabled));
      if ("code" in r) return fail(c, r.code);
      return c.json({ enabled });
    });
  optIn("/household/inference", (tx, enabled) => tx`select set_household_llm(${enabled})`);
  optIn("/household/inference/me", (tx, enabled) => tx`select set_member_llm(${enabled})`);

  app.post("/household/members", async (c) => {
    const b = await body(c);
    if (!b || typeof b.username !== "string" || (b.role !== undefined && (typeof b.role !== "string" || !ROLES.includes(b.role)))) return fail(c, "invalid");
    const username = b.username;
    const role = (b.role as string | undefined) ?? "member";
    const r = await guarded(c, async (tx) => (await tx`select user_id, username, display_name, role from add_household_member(${username}, ${role})`)[0] as unknown as Row);
    if ("code" in r) return fail(c, r.code);
    return c.json({ member: member(r.ok, ctxOf(c).userId) }, 201);
  });

  app.patch("/household/members/:userId", async (c) => {
    const id = c.req.param("userId");
    const b = await body(c);
    if (!b || typeof b.role !== "string" || !ROLES.includes(b.role)) return fail(c, "invalid");
    const role = b.role;
    if (!UUID.test(id)) return fail(c, "not_found");
    const r = await guarded(c, async (tx) => (await tx`select user_id, username, display_name, role from set_household_member_role(${id}, ${role})`)[0] as unknown as Row);
    if ("code" in r) return fail(c, r.code);
    return c.json({ member: member(r.ok, ctxOf(c).userId) });
  });

  app.delete("/household/members/:userId", async (c) => {
    const id = c.req.param("userId");
    if (!UUID.test(id)) return fail(c, "not_found");
    const r = await guarded(c, (tx) => tx`select remove_household_member(${id})`);
    if ("code" in r) return fail(c, r.code);
    return c.body(null, 204);
  });

  return app;
}
