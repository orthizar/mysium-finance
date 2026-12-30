# RFC 0013: Overlapping documents

- Status: Draft
- Author: AI-drafted (Claude Code), for maintainer review
- Date: 2026-12-30
- Roadmap issue: none yet
- Milestone: 0.4

## Summary

Every document that reconciles with its own totals is accepted, also when its period overlaps what
is already booked. A booking that several documents show is stored once and each of them is a source
of it. Where two documents contradict each other, the newer one is held and books nothing.

## Motivation

A second Yuh statement over a booked period (a monthly statement and the overview) was kept in
review, and so was any other partly overlapping statement. The user had to choose which document to
keep, although both are correct, and deleting one could lose bookings until the other was read again.

## Design

Matching (`packages/server/src/reconcile.ts`) is per account and currency, on booking date and
amount with multiplicity: two equal payments on a day stay two. Wording only picks between
candidates, since layouts word the same booking differently. Outside a shared period, only an
identical dedupe key matches. A camt.053 without a period element is dated by its balances, so it
starts on the day the previous statement closed: where the balances chain, each holds its own
bookings of that day. A stated period includes both ends, and equal balances prove nothing (the day
may net to zero).

A document is held (`review`) when

- a booking another document shows, on a day it fully covers, is missing from it,
- it has a booking that another document fully covering that day does not show, or
- the balances at the end of a common day differ.

A camt.053 is not taken to cover its first day (without a period element, nor its last), nor a CSV
export its first and last.

Data model (migration 036): `booking_sources.line` keeps each document's own reading of a booking
(text, details, boxes, dates), and `statements.opening_dated` marks a period taken from the
balances; statements stored earlier count as having a stated period. `transactions.file_id` names one of the sources. The document page
shows a booking in that document's words.

- **A reading held against another document** replaces nothing: what the file booked before stays.
  A reading that fails its own totals removes it, as before.
- **Reading again** removes the file's bookings that no other document shows. A shared one moves to
  another source if the new reading no longer shows it.
- **Deleting a file** moves its shared bookings to another source in the same transaction, so
  category, payback links and receipt stay. Shared documents come before private ones, originals
  before scans, then the oldest. Documents held for contradicting it are queued to be read again.

Scans (RFC 0009): an original still replaces a scan it covers. A scan may overlap what is stored
where the two agree.

## Security and privacy

No new data leaves the instance. `line` holds text already in the document, under the row-level
security of `booking_sources`.

## Alternatives considered

- **Keep refusing overlaps.** Safe, but refuses correct documents.
- **Match on text.** Layouts word one booking differently; a threshold merges or misses payments.
- **Let the newer document win.** Would delete bookings on the word of one reading.

## Rollout and compatibility

Migration 036 backfills `line` for the owning file of each booking. Documents read before it have
no source for bookings stored under another file; they are read again when that file is deleted.
Before downgrading, note that older code deletes a shared booking with its owning file.

## Open questions

- Linking a held document to the one it contradicts in the web app.
