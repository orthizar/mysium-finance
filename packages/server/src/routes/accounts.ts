import { orm, schema } from "@finance/core";
import { Hono } from "hono";
import type { Env } from "../identity";
import { ctxOf, dbOf, lockPrivacy, txOf, visible, type Ctx } from "../scope";
import { fail } from "./errors";
import { lockReparse } from "../keep-user-data";
import { settleInRequest } from "../settle";
import { namesAccount } from "../statements";

const { and, asc, eq, inArray, isNotNull, isNull, sql: q } = orm;
const { accounts, files, fees, holdings, parses, receipts, statements, trades, transactions } = schema;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether the caller is an admin of the request's household (the policy shows a member only their own membership). */
const isAdmin = async (c: Parameters<typeof dbOf>[0], ctx: Ctx) => {
  const r = await txOf(c)`select role from memberships where household_id = ${ctx.householdId} and user_id = ${ctx.userId}`;
  return r[0]?.role === "admin";
};

type Acct = { id: string; number: string; currency: string; kind: string; privateTo: string | null };
const present = (a: Acct, ctx: Ctx, admin: boolean, transactionCount: number) => ({
  id: a.id,
  number: a.number,
  currency: a.currency,
  kind: a.kind,
  private: a.privateTo !== null,
  mine: a.privateTo === ctx.userId,
  canMakePrivate: admin && a.privateTo === null,
  canMakeShared: a.privateTo === ctx.userId,
  transactionCount,
});

/** Accounts the caller can see, and the privacy toggle (RFC 0001 stage 4). Mounted under /v1. */
export function accountRoutes() {
  const app = new Hono<Env>();

  app.get("/accounts", async (c) => {
    const ctx = ctxOf(c);
    const admin = await isAdmin(c, ctx);
    const rows = await dbOf(c)
      .select({
        id: accounts.id,
        number: accounts.number,
        currency: accounts.currency,
        kind: accounts.kind,
        privateTo: accounts.privateTo,
        n: q<number>`(select count(*)::int from ${transactions} where ${transactions.accountId} = ${accounts.id} and ${visible(transactions, ctx)})`,
      })
      .from(accounts)
      .where(visible(accounts, ctx))
      .orderBy(asc(accounts.number), asc(accounts.currency));
    return c.json({ accounts: rows.map((r) => present(r, ctx, admin, r.n)) });
  });

  /**
   * Make an account private to the caller (an admin) or shared again (its owner), in the request's
   * one transaction: the account in every currency of its number (RFC 0012), its statements and
   * bookings, and the files that feed them. A file
   * becomes private only if EVERY account it feeds is private to the same person (a definer function
   * answers that, since the caller cannot see other members' private accounts); on making shared, a
   * file goes back to shared only when NO account it feeds is still private to anyone. Trades, holdings
   * and fees have no account: they follow their file. A receipt applied to one of the account's bookings
   * moves with it, and so does its photo. Rows and files of other accounts are not touched.
   */
  app.patch("/accounts/:id/privacy", async (c) => {
    const ctx = ctxOf(c);
    const id = c.req.param("id");
    let want: unknown;
    try {
      want = ((await c.req.json()) as { private?: unknown } | null)?.private;
    } catch {
      want = undefined;
    }
    if (typeof want !== "boolean") return fail(c, "invalid");
    if (!UUID.test(id)) return fail(c, "not_found");
    await lockReparse(dbOf(c), ctx.householdId); // before the privacy lock, as deleting a file does
    await lockPrivacy(txOf(c), ctx.householdId);
    const d = dbOf(c);
    const [a] = await d.select({ id: accounts.id, number: accounts.number, currency: accounts.currency, kind: accounts.kind, privateTo: accounts.privateTo }).from(accounts).where(and(eq(accounts.id, id), visible(accounts, ctx))).for("update");
    if (!a) return fail(c, "not_found");
    const admin = await isAdmin(c, ctx);
    if (want === (a.privateTo !== null)) return fail(c, "no_change");
    if (want && !admin) return fail(c, "not_admin");
    const to = want ? ctx.userId : null;

    // Privacy is a property of the number: every currency of it moves together.
    const ids = (await d.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.number, a.number), visible(accounts, ctx))).for("update")).map((x) => x.id);
    {
      await d.update(accounts).set({ privateTo: to }).where(and(inArray(accounts.id, ids), visible(accounts, ctx)));
      // Candidate files: those whose statements or bookings are in this account (rows the caller can see).
      const fed = await d.select({ f: statements.fileId }).from(statements).where(and(inArray(statements.accountId, ids), visible(statements, ctx)));
      const fedT = await d.select({ f: transactions.fileId }).from(transactions).where(and(inArray(transactions.accountId, ids), isNotNull(transactions.fileId), visible(transactions, ctx)));
      const candidates = [...new Set([...fed, ...fedT].map((x) => x.f!))];
      await d.update(statements).set({ privateTo: to }).where(and(inArray(statements.accountId, ids), visible(statements, ctx)));
      // A phone event's booking stays its sender's, whatever the account is (RFC 0010).
      await d.update(transactions).set({ privateTo: to }).where(and(inArray(transactions.accountId, ids), isNotNull(transactions.fileId), visible(transactions, ctx)));
      // Receipts applied to this account say what was bought, so they are as private as it, also while
      // their booking is gone (a re-parse that could not place them, a deleted statement).
      const split = await d
        .select({ id: receipts.id, file: receipts.fileId })
        .from(receipts)
        // The receipt on a phone event's booking stays as private as that booking (RFC 0010).
        .where(and(inArray(receipts.accountId, ids), eq(receipts.status, "applied"), visible(receipts, ctx), q`not exists (select 1 from ${transactions} where ${transactions.id} = ${receipts.transactionId} and ${transactions.fileId} is null)`));
      if (split.length) {
        await d.update(receipts).set({ privateTo: to }).where(and(inArray(receipts.id, split.map((r) => r.id)), visible(receipts, ctx)));
        await d.update(files).set({ privateTo: to, sharing: null }).where(and(inArray(files.id, split.map((r) => r.file)), visible(files, ctx)));
      }
      // Evidence (holdings, dividends) feeds no booking; it follows the account it names.
      const named = await d
        .select({ file: files.id, owner: files.privateTo, account: q<string>`${parses.summary}->>'readAccount'` })
        .from(parses)
        .innerJoin(files, and(eq(files.id, parses.fileId), visible(files, ctx)))
        .where(and(visible(parses, ctx), eq(parses.current, true), q`${parses.summary}->>'kind' = 'evidence'`, q`${parses.summary}->>'readAccount' is not null`));
      // Sharing again: not what another private account of the caller's still holds private.
      const still = want ? [] : await d.select({ number: accounts.number }).from(accounts).where(and(eq(accounts.privateTo, ctx.userId), visible(accounts, ctx)));
      const evidence = named
        .filter((e) => namesAccount(a.number, e.account) && e.owner === (want ? null : ctx.userId) && !still.some((o) => namesAccount(o.number, e.account)))
        .map((e) => e.file);
      // Making private: the files whose accounts are ALL private to the caller. Making shared: the files
      // that feed no private account any more (the owner null asks for "every account shared").
      const ask = async (owner: string | null) =>
        new Set(((await txOf(c)`select files_private_to_only as id from files_private_to_only(${candidates}::uuid[], ${owner})`) as unknown as { id: string }[]).map((x) => x.id));
      const ok = candidates.length ? await ask(want ? ctx.userId : null) : new Set<string>();
      const moved = [...candidates.filter((f) => ok.has(f)), ...evidence];
      const toPrivate = want ? moved : [];
      const toShared = want ? [] : moved;
      if (toPrivate.length) await d.update(files).set({ privateTo: ctx.userId, sharing: null }).where(and(inArray(files.id, toPrivate), isNull(files.privateTo), visible(files, ctx)));
      if (toShared.length) await d.update(files).set({ privateTo: null, sharing: null }).where(and(inArray(files.id, toShared), eq(files.privateTo, ctx.userId)));
      for (const [ids, value] of [[toPrivate, ctx.userId], [toShared, null]] as const) {
        if (!ids.length) continue;
        for (const t of [trades, holdings, fees]) await d.update(t).set({ privateTo: value }).where(and(inArray(t.fileId, [...ids]), visible(t, ctx)));
      }
    }
    await settleInRequest(txOf(c), ctx.householdId, ctx.userId);
    const [n] = await d.select({ n: q<number>`count(*)::int` }).from(transactions).where(and(eq(transactions.accountId, id), visible(transactions, ctx)));
    return c.json({ account: present({ ...a, privateTo: to }, ctx, admin, n?.n ?? 0) });
  });

  return app;
}
