# RFC 0010: Pending payments from phone notifications

- Status: Draft
- Author: @orthizar
- Date: 2026-12-23
- Roadmap issue: #148
- Milestone: 0.4

## Summary

An iPhone Shortcuts automation sends a payment event to Mysium Finance when a card is used or a
banking or TWINT app notifies. The event is shown as a **pending payment** and matched to the
statement booking when that arrives. An event is never a booking.

## Motivation

Spending appears only when a statement or export is uploaded, often weeks later. Without this,
nothing changes and totals stay correct; they are just late.

## What iOS offers

| Source | Automation | Data | Status |
|---|---|---|---|
| Wallet card payment | Transaction (iOS 17+) | card, merchant, amount | Documented; developers report occasional blank merchant or zero amount |
| Banking and TWINT apps | Notification received (iOS 27) | **unverified** | Reported by third parties; Apple's automation page does not describe it |

The second row must be checked on a device (an automation whose only step shows its input)
before any parser for it is written. Automations cannot be shared as files, so each user sets up
one per app by hand.

## Design

### Endpoint

`POST /api/events` with a device token, JSON:

```json
{ "source": "wallet", "occurredAt": "2026-12-23T12:00:00+01:00", "amount": "12.50",
  "currency": "CHF", "merchant": "Pizzeria Roma", "card": "Muster Card" }
```

A notification source sends `{ "source": "<app>", "occurredAt": "...", "title": "...", "body": "..." }`
instead. `source` is one of a fixed list. Amounts are parsed to integer Rappen without floats.

### Tokens

Tokens get a scope: `upload` (today's) or `events`. An `events` token can only append events: it
cannot read anything or upload documents. It is bound to one member and household, revocable,
and rate limited. Existing tokens keep the `upload` scope.

### Parsing

One small, fixed parser per source, tested with invented samples. No model. A notification the
parser does not recognise is **discarded and not stored**; only a per-source counter of
discarded events is kept, so a changed app wording is noticed.

### Storage

A new table `payment_events`: household, member, `private_to`, source, time, amount in Rappen,
currency, merchant, an idempotency key, and the matched transaction. Raw text is never stored.
Events are private to the sending member by default, and row-level security applies.

### No double counting

- A retried request has the same idempotency key and is stored once.
- Events with the same member, amount and currency within a few minutes from **different**
  sources are one payment (Wallet and the bank both notify). From the same source they stay two.
- A booking matches an event by amount, currency and a date window. A match hides the event.
  An ambiguous match is left for a person to decide.

### In totals

Pending payments are listed and summed **separately**. They are not part of balances, budgets,
"Money out", insights or exports. An event still unmatched after 45 days is marked as such and
can be dismissed. Incoming money and refunds are out of scope for the first version.

## Security and privacy

Banking notifications can contain balances, names, messages and one-time codes. The user
chooses which apps the automation forwards; the server keeps only the parsed fields above and
never logs request bodies. The endpoint is the second public route after `/api/ingest`: it needs
TLS, a size limit of a few kilobytes and a rate limit. A stolen `events` token can add false
pending entries, which touch no totals and can be deleted by revoking the token.

No real notification may be committed: samples are invented.

## Alternatives considered

- **Booking directly from events.** Rejected: no document total can check them.
- **Bank APIs or screen scraping.** A non-goal: no stored bank credentials.
- **Forwarding bank e-mail or SMS alerts.** Works on older iOS, but few banks send per-payment
  alerts and mail carries far more than a payment.
- **A model to read notification text.** Rejected for now: fixed formats, private content.

## Rollout and compatibility

One migration (next free number) and a new route; nothing changes for existing instances until a
user creates an `events` token. First the Wallet source, then one notification source at a time
after its text has been verified on a device. An Android sender can use the same endpoint later.

## Open questions

1. Private to the sender by default (proposed), or shared when the matched account is shared?
2. Which apps first?
3. Is 45 days the right age for an unmatched event?
4. Should pending payments appear in budgets, clearly marked (proposed: no)?
