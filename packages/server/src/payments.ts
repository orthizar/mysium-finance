// Which phone events report one payment (RFC 0010, step 4). Pure, and from the stored events alone,
// so the answer does not depend on the order they arrived in. One payment has at most one event of
// each role: the Wallet's and the card's notification as it happens (or TWINT's), and the account's
// notice that it was booked.
import type { schema } from "@finance/core";

type Source = typeof schema.bookingSources.$inferSelect;

/** Wallet and the card's app report a payment within seconds of each other. */
const TOGETHER = 5 * 60_000;
/** "Booked" follows hours to two days later; a long weekend makes it four. */
export const BOOKED_AFTER = 4;

/** Best first: whose name and date the payment takes. */
const ROLES = ["wallet", "card", "payment", "debit", "credit"];
export const roleOf = (e: Pick<Source, "kind" | "notice">): string => (e.kind === "wallet" ? "wallet" : (e.notice ?? e.kind));
export const byRole = (a: Pick<Source, "kind" | "notice">, b: Pick<Source, "kind" | "notice">) => ROLES.indexOf(roleOf(a)) - ROLES.indexOf(roleOf(b));
/** A report of the purchase itself, so its date is the day of purchase. */
export const isPurchase = (e: Pick<Source, "kind" | "notice">) => e.notice !== "debit" && e.notice !== "credit";

const plus = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10);
const time = (e: Source) => (e.occurredAt ?? e.createdAt).getTime();
const same = (a: Source, b: Source) => a.userId === b.userId && a.accountId === b.accountId && a.amount === b.amount && a.currency === b.currency;

/** Two phones hear of one booking on a shared account within this. */
const HEARD = 10 * 60_000;
/** A statement line can be booked this many days before the "booked" notice reaches the phone. */
export const NOTICE_BEFORE = 2;

const isNotice = (e: Source) => e.notice === "debit" || e.notice === "credit";

export interface Books {
  /** The booking date of the statement line an event is on. */
  bookedOn(e: Source): string | undefined;
  /** An account the household's members all see. */
  shared(accountId: string): boolean;
}

export interface Payments {
  /** Each with its best report first, in the order of those. */
  groups: Source[][];
  /** A member's copy of a notice another member's phone got too, to the one that stands for both. */
  copies: Map<Source, Source>;
}

/** The events as payments. */
export function payments(events: Source[], books: Books): Payments {
  const sorted = [...events].sort((a, b) => time(a) - time(b) || byRole(a, b) || String(a.userId).localeCompare(String(b.userId)));
  const of = new Map<Source, Source[]>(sorted.map((e) => [e, [e]]));
  const join = (a: Source, b: Source) => {
    of.get(a)!.push(b);
    of.set(b, of.get(a)!);
  };

  // Wallet and card: the closest in time first, so two equal payments a minute apart keep their own.
  const wallets = sorted.filter((e) => roleOf(e) === "wallet");
  const near = sorted
    .filter((e) => roleOf(e) === "card")
    .flatMap((card) => wallets.filter((w) => same(w, card) && Math.abs(time(w) - time(card)) <= TOGETHER).map((wallet) => ({ wallet, card })))
    .sort((a, b) => Math.abs(time(a.wallet) - time(a.card)) - Math.abs(time(b.wallet) - time(b.card)) || time(a.card) - time(b.card));
  for (const { wallet, card } of near) if (of.get(wallet)!.length === 1 && of.get(card)!.length === 1) join(wallet, card);

  // A shared account's booking is told to every member: alike and at once, one per member, is one
  // notice. What a person deleted or set apart is theirs alone.
  const notices: Source[][] = [];
  for (const e of sorted.filter((e) => isNotice(e) && !e.dismissedAt)) {
    const heard =
      !e.separate &&
      books.shared(e.accountId!) &&
      notices.find((n) => {
        const f = n[0]!;
        return !f.separate && f.notice === e.notice && f.accountId === e.accountId && f.amount === e.amount && f.currency === e.currency && time(e) - time(f) <= HEARD && !n.some((m) => m.userId === e.userId);
      });
    if (heard) heard.push(e);
    else notices.push([e]);
  }

  // Each "booked", oldest first, takes the oldest purchase still without one; of a notice heard twice,
  // the copy whose member made the purchase. A deleted purchase takes none: the booking it would
  // swallow may be another one's. Nor one a statement had already booked by then.
  const copies = new Map<Source, Source>();
  for (const notice of notices) {
    let stands: Source | undefined;
    if (notice[0]!.notice === "debit") {
      for (const p of sorted) {
        const debit = notice.find((d) => same(p, d));
        const line = books.bookedOn(p);
        if (
          !debit || !isPurchase(p) || of.get(p)!.some((m) => m.notice === "debit" || m.dismissedAt) ||
          p.date > debit.date || debit.date > plus(p.date, BOOKED_AFTER) || time(p) > time(debit) + TOGETHER ||
          (line !== undefined && line < plus(debit.date, -NOTICE_BEFORE))
        ) continue;
        join(p, debit);
        stands = debit;
        break;
      }
    }
    stands ??= notice.find((e) => e.chosenKey) ?? notice.find((e) => books.bookedOn(e)) ?? notice[0]!;
    for (const e of notice) if (e !== stands) copies.set(e, stands);
  }

  const groups = [...new Set(of.values())].filter((g) => !(g.length === 1 && copies.has(g[0]!))).map((g) => g.sort(byRole)).sort((a, b) => a[0]!.date.localeCompare(b[0]!.date) || time(a[0]!) - time(b[0]!));
  return { groups, copies };
}
