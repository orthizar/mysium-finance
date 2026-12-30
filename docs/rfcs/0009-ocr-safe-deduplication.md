# RFC 0009: Safe de-duplication so OCR-read documents can book

- Status: Accepted (2026-12-22)
- Author: AI-drafted (Claude Code), for maintainer review
- Date: 2026-12-22
- Roadmap issue: #63
- Milestone: 0.7

## Summary

A scanned account statement may create bookings when it reconciles, fills a period that nothing
else covers, and a person confirms it. A text original (PDF, camt.053, CSV) that arrives later
replaces the scan's bookings. De-duplication of scans never relies on booking text.

## Motivation

OCR results never book today (`parse-job.ts`), because one misread character changes the
per-booking `dedupe_key` and the same money would count twice. Someone who only has paper or a
photo cannot get their history in. Documents stored before OCR existed were also never read.

## Design

### Gate for an OCR statement

All of these, decided inside the existing per-account advisory lock:

1. An account statement (not a card bill, proof or evidence), with all checks passing, at least
   one of them a total.
2. A valid IBAN (mod-97), period start and end, opening and closing balance.
3. The account already exists, or the user confirms the number as new. A misread IBAN would
   otherwise open a second account that no overlap check can see.
4. **No contradiction** with what other documents of the account show. Until
   [RFC 0013](0013-overlapping-documents.md) this condition refused any overlap.
5. Where a stored neighbour is adjacent, its balance must chain. A gap is allowed and shown.
6. The user presses "Book from scan" after seeing the lines beside the image. Totals cannot
   catch a misread date or text, or two amount errors that cancel.

Anything else stays in review, with the failed condition as a check. Card bills print no period
and balances that can be compared this way, so they never book from OCR. Trades, fees and
holdings from OCR stay unbooked.

### The original always wins

This is what makes the order of upload irrelevant. When a non-OCR statement for the account
arrives:

- if its period **covers** an OCR statement's period, that statement and its bookings are deleted
  and the original is booked, in one transaction;
- if it only **partly** overlaps one, both are kept where they agree and the original is held where
  they contradict (RFC 0013; before it, any partial overlap was held).

This runs for every source, including PDF against PDF, where today only the dedupe key applies.
The scan's file and parse remain, marked "replaced by" the original. A user's category, rule and
reimbursement link move to the new booking when date and amount match exactly one; otherwise
they are listed for the user.

### Data model

One migration: `statements.via_ocr boolean not null default false`, and
`files.ocr_confirmed text`, a hash of the confirmed account, period, balances and lines. A
reparse books again only if the result has the same hash; a changed reading returns to review.
Existing rows need no backfill, as no OCR statement exists.

### Reparse for older documents

An explicit action, "Read scans again", queues `parse` for the household's files that are images
or have a current review parse for lack of text. It books nothing by itself. It is not run by a
migration, so an upgrade does not start hours of OCR unasked.

### Tests

Synthetic scans rendered with `pdftoppm`: scan then original, original then scan, partial
overlap, adjacent months, misread IBAN, cancelling amount errors, concurrent parses, reparse.
The first two must end with each booking exactly once.

## Security and privacy

No new data leaves the instance, and no real scan is needed. Household and private-account rules
apply unchanged: confirmation and replacement require the same visibility as the account, and a
foreign private account is refused as today. A scan is user-supplied and can be forged; booked
statements from scans are labelled as such.

## Alternatives considered

- **Fuzzy matching of booking texts.** A threshold either merges two real payments or misses one.
- **Matching on date and amount only.** Two equal coffees on one day are normal.
- **Automatic booking when reconciled.** Saves a tap, but totals do not prove each line.
- **Never book scans** (today). Safe, but paper-only history stays out.

## Rollout and compatibility

One migration. Nothing books until a user confirms. Rolling back the code leaves scan bookings
in place without replacement, so delete the scan files before downgrading.

## Open questions

Decisions for the maintainer:

1. **Confirmation required** (proposed), or automatic when conditions 1 to 5 hold on an account
   whose neighbouring statement chains?
2. **Replacement deletes the scan's bookings** automatically (proposed), or asks first?
3. **Card bills from scans:** stay excluded (proposed), or get their own rule later?

## Decision record

Accepted by the maintainer (2026-12-22): a person confirms each scan before it books; other open decisions take the proposed option.
