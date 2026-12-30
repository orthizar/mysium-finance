// Phone events (RFC 0010): `POST /api/events`, the second route the reverse proxy sends straight to
// the backend, and what a member does with what arrived. A member acts on their own events only.
import { db, orm, schema, withCtx, type Scoped, type Sql, type Tx } from "@finance/core";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { enqueueCategorise } from "../categorise-job";
import { contentKey, parseEvent, sourceOf, type PhoneEvent } from "../events";
import type { Env } from "../identity";
import { lockReparse } from "../keep-user-data";
import { byRole, isPurchase, roleOf } from "../payments";
import { ctxOf, dbOf, txOf, visible } from "../scope";
import { asWorker, attach, detach, NO_BOOKING, PHONE_SOURCES, roomFor, settle, type Source } from "../settle";
import { hashToken, RateLimiter, type Found } from "./tokens";

const { and, asc, eq, inArray, isNotNull, sql: q } = orm;
const { accounts, bookingSources, eventCards, ingestTokens, settings, transactions } = schema;

export const MAX_EVENT = 4 * 1024;
const DISCARDED = "events_discarded";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Not a name notice or a card credit: those have no account to choose. */
const books = q`coalesce(${bookingSources.notice}, '') not in ('name', 'card_credit')`;
/** How far from the event's day a person may pick the statement line themselves. */
export const MERGE_DAYS = { before: 3, after: 14 };

export interface EventDeps {
  find(hash: string): Promise<Found | undefined>;
  /** Stores the event and books it. `waiting`: its card has no account yet. */
  record(tok: Found, event: PhoneEvent, key: string): Promise<{ duplicate: boolean; waiting: boolean }>;
  /** Count a request that was not understood; nothing of it is kept. */
  discard(tok: Found, source: string): Promise<void>;
}

export function eventDeps(pool: Sql): EventDeps {
  const run = <T>(tok: Found, fn: (tx: Tx, sql: Scoped) => Promise<T>) => withCtx(pool, { householdId: tok.householdId, worker: true }, (sql) => db(sql).transaction((tx) => fn(tx, sql)));
  const touch = (tx: Tx, tok: Found) => tx.update(ingestTokens).set({ lastUsedAt: q`now()` }).where(and(eq(ingestTokens.id, tok.tokenId), eq(ingestTokens.householdId, tok.householdId)));
  return {
    async find(hash) {
      const [r] = await pool`select token_id, user_id, household_id from find_event_token(${hash})`;
      return r ? { tokenId: r.token_id as string, userId: r.user_id as string, householdId: r.household_id as string } : undefined;
    },
    record: (tok, e, key) =>
      run(tok, async (tx, sql) => {
        await lockReparse(tx, tok.householdId);
        // What books nothing waits for no account.
        const booksNothing = e.notice !== undefined && NO_BOOKING.includes(e.notice);
        const [card] =
          booksNothing
            ? []
            : await tx
                .select({ accountId: eventCards.accountId })
                .from(eventCards)
                .where(and(eq(eventCards.householdId, tok.householdId), eq(eventCards.userId, tok.userId), eq(eventCards.source, e.source), eq(eventCards.card, e.card)));
        const added = await tx
          .insert(bookingSources)
          .values({ householdId: tok.householdId, privateTo: tok.userId, userId: tok.userId, tokenId: tok.tokenId, kind: e.source, notice: e.notice ?? null, amount: e.amount, currency: e.currency, date: e.date, occurredAt: e.occurredAt, merchant: e.merchant, card: e.card, accountId: card?.accountId ?? null, idempotencyKey: key })
          .onConflictDoNothing({ target: [bookingSources.householdId, bookingSources.userId, bookingSources.idempotencyKey] })
          .returning({ id: bookingSources.id });
        await touch(tx, tok);
        if (added.length) {
          await settle(tx, tok.householdId, added[0]!.id);
          await enqueueCategorise(sql, tok.householdId);
        }
        return { duplicate: !added.length, waiting: !card && !booksNothing };
      }),
    discard: (tok, source) =>
      run(tok, async (tx) => {
        const bump = q`jsonb_set(${settings.value}, array[${source}], to_jsonb(coalesce((${settings.value} ->> ${source})::int, 0) + 1))`;
        await tx
          .insert(settings)
          .values({ householdId: tok.householdId, userId: tok.userId, key: DISCARDED, value: { [source]: 1 } })
          .onConflictDoUpdate({ target: [settings.householdId, settings.userId, settings.key], targetWhere: q`${settings.userId} is not null`, set: { value: bump } });
        await touch(tx, tok);
      }),
  };
}

const say = (message: string, extra: object = {}) => ({ ...extra, message: `Mysium Finance: ${message}` });

/** `secret` keys the content hash; changing it only makes a late retry count as new. */
export function eventRoute(deps: EventDeps, secret: string, limiter = new RateLimiter(60, 10 * 60_000)) {
  const app = new Hono<{ Variables: { tok: Found } }>();
  // Before anything reads the body, as `/api/ingest` does.
  const authorise = createMiddleware<{ Variables: { tok: Found } }>(async (c, next) => {
    const m = /^Bearer\s+(\S+)$/.exec(c.req.header("authorization") ?? "");
    const tok = m ? await deps.find(hashToken(m[1]!)) : undefined;
    if (!tok) return c.json(say("token missing or revoked", { error: "unauthorized" }), 401);
    if (!limiter.allow(tok.tokenId)) return c.json(say("too many events, try again later", { error: "rate limited" }), 429);
    c.set("tok", tok);
    await next();
  });
  app.post("/api/events", authorise, bodyLimit({ maxSize: MAX_EVENT, onError: (c) => c.json(say("event too large", { error: "too large" }), 413) }), async (c) => {
    const tok = c.get("tok");
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const source = sourceOf(body?.source);
    if (!source) return c.json(say("unknown source", { error: "unknown source" }), 400);
    const event = parseEvent(body!);
    if (event === "ignored") return c.json(say("nothing to record", { ignored: true }));
    const header = c.req.header("idempotency-key");
    if (!event || (header !== undefined && (!header || header.length > 200))) {
      await deps.discard(tok, source);
      // The source only: nothing of the message is logged.
      console.warn(`events: a ${source} message was not understood`);
      return c.json(say("event not understood, nothing stored", { error: "not understood" }), 400);
    }
    const r = await deps.record(tok, event, header ? `key:${header}` : contentKey(event, secret));
    return c.json(say(r.duplicate ? "already recorded" : r.waiting ? "recorded, choose the card's account in Settings" : "recorded", r));
  });
  return app;
}

const day = (iso: string, plus: number) => new Date(Date.parse(iso) + plus * 86_400_000).toISOString().slice(0, 10);

/** What the household member may see of a booking's sources, and which lines they may merge their event into. */
export async function sourcesOf(c: Parameters<typeof ctxOf>[0], booking: { id: string; fileId: string | null; accountId: string }) {
  const d = dbOf(c);
  const ctx = ctxOf(c);
  const rows = await d
    .select()
    .from(bookingSources)
    .where(and(visible(bookingSources, ctx), eq(bookingSources.transactionId, booking.id)))
    .orderBy(asc(bookingSources.createdAt), asc(bookingSources.id));
  const mine = booking.fileId ? [] : rows.filter((s) => s.userId === ctx.userId && PHONE_SOURCES.some((k) => k === s.kind)).sort(byRole);
  const own = mine[0];
  // A line takes one event of each kind.
  const taken = q.join(mine.map((s) => q`(${s.kind}, ${s.notice ?? ""})`), q`, `);
  // The number's accounts in every currency: a payment in EUR may have been booked in francs.
  const sameNumber = d.select({ number: accounts.number }).from(accounts).where(eq(accounts.id, booking.accountId));
  const siblings = d.select({ id: accounts.id }).from(accounts).where(and(visible(accounts, ctx), inArray(accounts.number, sameNumber)));
  const lines = own
    ? await d
        .select({ id: transactions.id, booking_date: transactions.bookingDate, amount: transactions.amount, currency: transactions.currency, text: transactions.text, counterparty: transactions.counterparty })
        .from(transactions)
        .where(
          and(
            visible(transactions, ctx),
            isNotNull(transactions.fileId),
            inArray(transactions.accountId, siblings),
            // A "booked" notice comes after the booking, so its window starts earlier.
            q`coalesce(${transactions.purchaseDate}, ${transactions.bookingDate}) between ${day(own.date, isPurchase(own) ? -MERGE_DAYS.before : -MERGE_DAYS.after)} and ${day(own.date, MERGE_DAYS.after)}`,
            q`not exists (select 1 from ${bookingSources} where ${bookingSources.transactionId} = ${transactions.id} and (${bookingSources.kind}, coalesce(${bookingSources.notice}, '')) in (${taken}))`,
          ),
        )
        // The same amount and currency first, then the nearest day.
        .orderBy(q`${transactions.amount} <> ${own.amount} or ${transactions.currency} <> ${own.currency}`, q`abs(${transactions.bookingDate} - ${own.date}::date)`, asc(transactions.id))
        .limit(20)
    : [];
  return {
    sources: rows.map((s) => ({ id: s.id, kind: s.kind, ...(s.notice && { notice: s.notice }), amount: s.amount, currency: s.currency, date: s.date, purchase_date: s.purchaseDate, occurred_at: s.occurredAt, merchant: s.merchant, card: s.card, file_id: s.fileId, mine: s.userId === ctx.userId })),
    merge: lines,
  };
}

/** Sources and cards of the signed-in member. Mounted under /v1. */
export function sourceRoutes() {
  const app = new Hono<Env>();

  /** The caller's own event, or undefined. */
  const own = async (c: Parameters<typeof ctxOf>[0], id: string) =>
    UUID.test(id)
      ? (await dbOf(c).select().from(bookingSources).where(and(visible(bookingSources, ctxOf(c)), eq(bookingSources.id, id), eq(bookingSources.userId, ctxOf(c).userId), inArray(bookingSources.kind, [...PHONE_SOURCES]))))[0]
      : undefined;

  /** Change one of the caller's events and match again, in one step for the household. */
  const change = async (c: Parameters<typeof ctxOf>[0], fn: (tx: Tx, event: Source, booking: { id: string; fileId: string | null; held: string | null } | undefined, all: Source[]) => Promise<string | void>) => {
    const ctx = ctxOf(c);
    const id = c.req.param("id")!;
    if (!(await own(c, id))) return c.json({ error: "not found" }, 404);
    const refused = await asWorker(txOf(c), ctx.householdId, ctx.userId, async (tx) => {
      await lockReparse(tx, ctx.householdId);
      const [event] = await tx.select().from(bookingSources).where(and(eq(bookingSources.id, id), eq(bookingSources.householdId, ctx.householdId), eq(bookingSources.userId, ctx.userId)));
      if (!event || event.dismissedAt) return "gone";
      const [booking] = event.transactionId ? await tx.select({ id: transactions.id, fileId: transactions.fileId, held: transactions.held }).from(transactions).where(eq(transactions.id, event.transactionId)) : [];
      // Everything the caller's phone said of this payment, the named event first.
      const others = booking
        ? await tx.select().from(bookingSources).where(and(eq(bookingSources.householdId, ctx.householdId), eq(bookingSources.userId, ctx.userId), eq(bookingSources.transactionId, booking.id), inArray(bookingSources.kind, [...PHONE_SOURCES])))
        : [];
      const why = await fn(tx, event, booking, [event, ...others.filter((o) => o.id !== event.id)]);
      if (!why) await settle(tx, ctx.householdId);
      return why;
    });
    if (refused) return c.json({ error: refused, code: refused }, 409);
    await enqueueCategorise(txOf(c), ctx.householdId);
    return c.json({ ok: true });
  };
  const set = (tx: Tx, event: Source, values: Partial<typeof bookingSources.$inferInsert>) => tx.update(bookingSources).set(values).where(and(eq(bookingSources.id, event.id), eq(bookingSources.householdId, event.householdId)));
  const drop = (tx: Tx, hid: string, id: string) => tx.delete(transactions).where(and(eq(transactions.id, id), eq(transactions.householdId, hid)));

  /** "It is this line": the event becomes a source of it, and its own booking goes. */
  app.post("/sources/:id/merge", async (c) => {
    const body = await c.req.json<{ transactionId?: unknown }>().catch(() => null);
    const target = typeof body?.transactionId === "string" && UUID.test(body.transactionId) ? body.transactionId : undefined;
    // What the caller may not see they may not merge into.
    const [line] = target ? await dbOf(c).select().from(transactions).where(and(visible(transactions, ctxOf(c)), eq(transactions.id, target), isNotNull(transactions.fileId))) : [];
    if (!line) return c.json({ error: "not found" }, 404);
    return change(c, async (tx, event, booking, all) => {
      const date = line.purchaseDate ?? line.bookingDate;
      if (booking?.fileId) return "already_matched";
      const numbers = event.accountId ? await tx.select({ number: accounts.number }).from(accounts).where(inArray(accounts.id, [line.accountId, event.accountId])) : [];
      if (!numbers.length || numbers.some((a) => a.number !== numbers[0]!.number) || date < day(event.date, isPurchase(event) ? -MERGE_DAYS.before : -MERGE_DAYS.after) || date > day(event.date, MERGE_DAYS.after)) return "no_match";
      for (const e of all) if (!(await roomFor(tx, e.householdId, line.id, e))) return "line_used";
      for (const e of all) {
        await set(tx, e, { separate: false, chosenKey: line.dedupeKey });
        await attach(tx, e.householdId, e, line.id);
      }
    });
  });

  /** Undo a match: the line stays as the bank wrote it, the event gets its own booking again. */
  app.post("/sources/:id/split", (c) =>
    change(c, async (tx, _event, booking, all) => {
      if (!booking?.fileId) return "not_matched";
      for (const e of all) {
        await detach(tx, e.householdId, e);
        await set(tx, e, { separate: true, chosenKey: null });
      }
    }),
  );

  /** "This was another payment": the event's booking counts, whatever the statements say. */
  app.post("/sources/:id/keep", (c) =>
    change(c, async (tx, _event, booking, all) => {
      if (booking?.fileId) return "already_matched";
      if (booking?.held === "foreign") return "foreign";
      for (const e of all) await set(tx, e, { separate: true, chosenKey: null });
    }),
  );

  /** Delete what the phone sent. A statement booking it confirmed stays. */
  app.delete("/sources/:id", (c) =>
    change(c, async (tx, event, booking, all) => {
      if (booking?.fileId) for (const e of all) await detach(tx, e.householdId, e);
      else if (booking) await drop(tx, event.householdId, booking.id);
      for (const e of all) await set(tx, e, { dismissedAt: new Date(), transactionId: null, kept: null, chosenKey: null });
    }),
  );

  app.get("/events/cards", async (c) => {
    const d = dbOf(c);
    const ctx = ctxOf(c);
    const seen = await d
      .select({
        source: bookingSources.kind,
        card: q<string>`coalesce(${bookingSources.card}, '')`,
        waiting: q<number>`(count(*) filter (where ${bookingSources.accountId} is null and ${bookingSources.dismissedAt} is null))::int`,
      })
      .from(bookingSources)
      .where(and(visible(bookingSources, ctx), eq(bookingSources.userId, ctx.userId), inArray(bookingSources.kind, [...PHONE_SOURCES]), books))
      .groupBy(bookingSources.kind, q`2`)
      .orderBy(q`2`);
    const assigned = await d.select().from(eventCards).where(and(eq(eventCards.householdId, ctx.householdId), eq(eventCards.userId, ctx.userId)));
    const accts = await d.select({ id: accounts.id, kind: accounts.kind, number: accounts.number, name: accounts.name, currency: accounts.currency }).from(accounts).where(visible(accounts, ctx)).orderBy(accounts.kind, accounts.number, accounts.currency);
    const [discarded] = await d.select({ value: settings.value }).from(settings).where(and(eq(settings.householdId, ctx.householdId), eq(settings.userId, ctx.userId), eq(settings.key, DISCARDED)));
    const cards = seen.map((s) => ({ ...s, accountId: assigned.find((a) => a.source === s.source && a.card === s.card)?.accountId ?? null }));
    return c.json({ cards, accounts: accts, discarded: discarded?.value ?? {} });
  });

  /** "Payments with this card belong to this account", also for the ones that are waiting. */
  app.put("/events/cards", async (c) => {
    const ctx = ctxOf(c);
    const b = await c.req.json<{ source?: unknown; card?: unknown; accountId?: unknown }>().catch(() => null);
    const source = PHONE_SOURCES.find((s) => s === b?.source);
    const card = typeof b?.card === "string" && b.card.length <= 100 ? b.card : undefined;
    const accountId = typeof b?.accountId === "string" && UUID.test(b.accountId) ? b.accountId : undefined;
    if (!source || card === undefined || !accountId) return c.json({ error: "source, card and accountId required", code: "invalid" }, 400);
    const [account] = await dbOf(c).select({ id: accounts.id }).from(accounts).where(and(visible(accounts, ctx), eq(accounts.id, accountId)));
    if (!account) return c.json({ error: "not found" }, 404);
    await dbOf(c)
      .insert(eventCards)
      .values({ householdId: ctx.householdId, userId: ctx.userId, source, card, accountId })
      .onConflictDoUpdate({ target: [eventCards.householdId, eventCards.userId, eventCards.source, eventCards.card], set: { accountId } });
    await asWorker(txOf(c), ctx.householdId, ctx.userId, async (tx) => {
      await lockReparse(tx, ctx.householdId);
      // What a statement already confirms stays where it is.
      await tx
        .update(bookingSources)
        .set({ accountId })
        .where(
          and(
            eq(bookingSources.householdId, ctx.householdId),
            eq(bookingSources.userId, ctx.userId),
            eq(bookingSources.kind, source),
            eq(bookingSources.card, card),
            books,
            q`not exists (select 1 from ${transactions} where ${transactions.id} = ${bookingSources.transactionId} and ${transactions.fileId} is not null)`,
          ),
        );
      await settle(tx, ctx.householdId);
    });
    await enqueueCategorise(txOf(c), ctx.householdId);
    return c.json({ ok: true });
  });

  return app;
}

/** Remove everything a token created (RFC 0010): its events and their unconfirmed bookings. */
export async function removeTokenEvents(tx: Tx, householdId: string, userId: string, tokenId: string) {
  await lockReparse(tx, householdId);
  const mine = and(eq(bookingSources.householdId, householdId), eq(bookingSources.userId, userId), eq(bookingSources.tokenId, tokenId));
  for (const e of await tx.select().from(bookingSources).where(mine)) {
    if (!e.transactionId) continue;
    const [t] = await tx.select({ fileId: transactions.fileId }).from(transactions).where(eq(transactions.id, e.transactionId));
    if (t?.fileId) await detach(tx, householdId, e);
    else await tx.delete(transactions).where(and(eq(transactions.id, e.transactionId), eq(transactions.householdId, householdId)));
  }
  await tx.delete(bookingSources).where(mine);
  await settle(tx, householdId);
}
