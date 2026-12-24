# RFC 0010: Payments from phone notifications, and bookings with several sources

- Status: Accepted (2026-12-24)
- Author: @orthizar
- Date: 2026-12-23
- Roadmap issue: #148
- Milestone: 0.4

## Summary

An iPhone Shortcuts automation sends a payment event when a card is used or a banking or TWINT
app notifies. The event creates a **booking** that lists and totals treat like any other. When the
statement arrives, both are kept as **sources** of one booking, which is shown and counted once.
The same model applies to every source of a booking.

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

### One booking, several sources

A new table `booking_sources` holds every sighting of a payment: the booking it belongs to, the
kind (statement, camt.053, CSV, receipt, confirmation, wallet, notification), the file or event,
and what that source said (amount in Rappen, currency, date and time, merchant text). Nothing a
source said is overwritten. `private_to` and row-level security apply. Raw notification text is
never stored.

`transactions` stays the single row that lists and totals read, so nothing has to deduplicate at
query time. Its fields are chosen from its sources:

| Field | Taken from, first that has it |
|---|---|
| Anything the user set | the user |
| Amount, currency, booking date, account | statement, camt.053, CSV; else the event |
| Time of purchase, merchant name | wallet, notification; else the statement text |
| Items | receipt |

A booking with no statement, camt.053 or CSV source is **unconfirmed** and is marked as such.

The list shows one row with a badge per source; opening it shows what each source recorded and
where they differ.

### Matching

- A retried request has the same idempotency key and is stored once.
- Events from **different** phone sources with the same member, amount and currency within a few
  minutes are one payment. From the same source they stay two.
- A statement line joins an unconfirmed booking with the same account, amount and currency within
  a date window. Each line and each event is used once, so two equal purchases stay two bookings.
- An ambiguous match is not guessed: both stay, flagged as a possible duplicate, and the user
  merges or splits them. Every automatic match can be undone.
- A foreign-currency event may differ from the CHF booking; it is matched only by the user.

The user assigns each card and app to an account once, so events carry an account.

### Totals and balances

Unconfirmed bookings count in lists, "Money out", budgets and insights, and totals say how much
of them is unconfirmed. Balances and reconciliation use statement sources only.

Deleting or re-reading a statement removes its sources. A booking with other sources falls back to
unconfirmed; one without any is removed. User-set data stays with the booking.

### Rules this changes

AGENTS.md says a parse that does not reconcile creates no bookings. That stays for documents.
Accepting this RFC adds one exception: a phone event creates an unconfirmed booking, which never
enters a balance or a reconciliation.

## Security and privacy

Banking notifications can contain balances, names, messages and one-time codes. The user
chooses which apps the automation forwards; the server keeps only the parsed fields and never
logs request bodies. The endpoint is the second public route after `/api/ingest`: it needs TLS,
a size limit of a few kilobytes and a rate limit. A stolen `events` token can add false
unconfirmed bookings, which now do appear in totals: revoking a token offers to remove
everything it created.

No real notification may be committed: samples are invented.

## Alternatives considered

- **Keep events apart from bookings as "pending".** The first draft. Rejected by the maintainer:
  they should behave like bookings.
- **One booking row per source, hidden at query time.** Rejected: every total, export and budget
  would have to deduplicate, and one missed query counts money twice.
- **Overwrite the event when the statement arrives.** Rejected: loses where it was recorded and
  the richer data.
- **Bank APIs or screen scraping.** A non-goal: no stored bank credentials.
- **A model to read notification text.** Rejected for now: fixed formats, private content.

## Rollout and compatibility

1. `booking_sources`, filled from existing bookings and evidence; no visible change.
2. The list and detail views show sources.
3. The `events` token and endpoint, with the Wallet source.
4. One notification source at a time, after its text has been captured on a device.

An Android sender can use the same endpoint later.

## Decision record

Accepted by the maintainer (2026-12-24). An unconfirmed booking that a later statement covers but
does not contain **stops counting** and waits for the user to keep or delete it. Events are private
to the sending member by default; the first notification apps follow once their text has been
captured on a device.
