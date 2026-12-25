# RFC 0012: Foreign-currency accounts

- Status: Draft
- Author: @orthizar
- Date: 2026-12-25
- Roadmap issue: #207
- Milestone: 0.4

## Summary

A booking is stored in its account's own currency, in that currency's minor unit, and reconciles
in that currency. Francs are computed when a total is read, from rates found in the household's
own statements or typed in by a member. No external rate service. An amount without a rate is
left out of the franc total and reported next to it; it is never counted 1:1 and never dropped
silently.

## Motivation

Parsers, the CSV mapping, camt.053, OCR suggestions and the Yuh parser (#208) all refuse or skip
anything but CHF, so a EUR or USD statement waits in review and its money is invisible.

`transactions.currency` exists (`not null default 'CHF'`), but `storeStatement` never sets it,
every total runs `sum(amount)` over all rows, and `accounts` is unique on
`(household_id, number)`. Yuh prints one IBAN for all its currencies, so simply relaxing the
parsers would add euros to francs and merge three balances into one account.

## Design

### Currencies and amounts

Supported at first: CHF, EUR, USD, GBP, an allow-list in `core`. All have two decimals, so the
`bigint` columns keep their meaning: hundredths of the row's currency (Rappen for CHF). Columns
are not renamed. Currencies with 0 or 3 decimals (JPY, KWD) stay refused; adding one needs an
exponent in formatting, parsing and conversion, and its own change.

### Data model (next free migration)

| Change | Detail |
|---|---|
| `accounts.currency` | `text not null default 'CHF'`; unique becomes `(household_id, number, currency)` |
| `transactions.currency` | already there; `storeStatement` sets it from the parsed statement |
| `statements` | no column; the currency is the account's |
| `fx_rates` (new) | `household_id, private_to, currency, as_of date, rate numeric(20,10) > 0` (CHF per 1 unit), manual entries only |
| `fx_observations` (new view, `security_invoker`) | manual rates and the rates statements show, see below |

Existing rows are all CHF and get the default. No amount, dedupe key or user input changes.

### Parsers

`ParsedStatement` gains `currency`; `ParsedTxn.currency` widens from the literal `"CHF"`. The host
requires the two to agree. Printed-total checks are unchanged and run in the statement's currency.

- **camt.053:** take `Ccy` from the balances; keep a check that balances and all entries share one
  supported currency.
- **CSV:** `CsvMapping.currency` accepts the allow-list. One mapping, one currency.
- **Yuh:** one `ParsedStatement` per currency section, each with its own checks; one failing
  section still fails the whole file. A section with no movement and zero balances is skipped.
- **OCR/model suggestions:** same allow-list instead of "currency is CHF".
- **PostFinance card:** unchanged. The bill is in francs; `fx` already keeps the foreign amount.

### Identity, dedupe, coverage

The account segment of a dedupe key stays `<number>` for CHF and becomes `<number>/EUR`
otherwise, so stored keys and `settle`'s `split("|")` keep working. `coverageOf`, its advisory
lock and `foreignAccount` go by number *and* currency, with one exception: privacy is a property
of the number. A new currency under an existing number inherits its `private_to`, and a private
number stays closed to other members in every currency. Making an account private or shared
applies to all its currencies. `keep-user-data.ts` compares accounts by number and currency.

### Rates

`fx_observations` yields `(household_id, private_to, currency, as_of, chf_minor, foreign_minor,
source)`:

1. **manual:** `fx_rates`.
2. **exchange:** two Yuh exchange legs (bare `Transfer`) on the same number and date, opposite
   signs, one CHF and one not, exactly one candidate on each side. The rate is what was paid,
   spread included. Ambiguous pairs yield nothing.
3. **card:** a CHF booking whose `fx` names a supported currency and prints a rate (PostFinance
   `Kurs`). The processing fee is not part of the rate.

Nothing derived is stored, so deleting or re-parsing a file takes its rates with it and row-level
security applies unchanged.

The rate for a booking or balance in currency C on date D:

- only observations that are shared, or private to the same person as the row. A shared booking
  thus converts the same for every member, and a private rate cannot show in a shared total;
- the nearest date within 31 days of D, the earlier one on a tie (statements are often uploaded
  long after, so later observations count);
- on that date a manual rate wins; else the day's observations of the best source (exchange
  before card), weighted: `sum(chf_minor) / sum(foreign_minor)`.

This is one SQL lateral join, exposed as a view `transactions_chf` (`amount_chf` null when there
is no rate) that every total reads. It is computed on read, so entering a rate corrects all
past figures at once.

### Rounding

`round(amount * rate)` in SQL `numeric`, per booking, half away from zero; totals add the rounded
values, so a list and its total agree. Balances convert the balance, not the sum of converted
bookings. Franc figures therefore do **not** reconcile (opening + bookings ≠ closing when rates
move), and nothing checks them; the difference is exchange gain or loss, which is not reported
here. Reconciliation is only ever in the account's currency.

### Totals and screens

| Where | Change |
|---|---|
| Booking list, detail | own currency first, "≈ CHF" beside it; day nets and in/out in CHF |
| Amount filter and sort | on the CHF value; unconverted rows sort last and match no range |
| CSV export | columns `Amount, Currency, Amount CHF` (the last empty without a rate) |
| Monthly summary, spending, merchants | sum `amount_chf` |
| Receipt shares, reimbursements | convert each booking, then net and apportion as now, so parts still add up. If any booking in a netted group has no rate, the whole group is unconverted |
| Payback candidates | "not more than the expense" compares CHF, or same currency |
| Receipts | match a booking of the receipt's own currency (replaces "CHF only"; `receipt_parts` joins on currency too) |
| Insights | computed in CHF. A month with unconverted spending or income produces no facts, and neither is it used as a baseline; the response says why |
| Budgets, goals, savings goal | stay in francs. A budget with unconverted spending shows "at least" |
| Balances, balance chart | each account shown in its own currency; the total converts each balance at that day's rate and names the accounts it had to leave out |

Every response with a franc total carries `unconverted: [{ currency, amount, count }]` (empty in a
CHF-only household). The UI shows it beside the total ("+ EUR 120.00 without a rate") with a link
to enter one. A test fails the build if a route sums `transactions.amount` directly.

### Transfers, exchanges, phone events

- Both legs of an exchange are `transfer.own`, so they are in neither income nor spending. The
  fee or spread inside them is not shown as a cost. A franc transfer to one's own EUR account is
  already recognised by the IBAN or name.
- `settle` already compares currencies. Phone events match and count when a sibling account with
  the event's currency exists: a card assigned to a number resolves to that currency's account.
  `held = 'foreign'` remains only when there is none (a EUR payment on a franc card, which the
  statement later books in francs).
- Investments, holdings, prices and the e-tax statement are untouched; they are already in francs.

## Security and privacy

`fx_rates` gets the same forced row-level security as `receipts` (household plus `private_to`,
and the worker policy). It joins the household move and owner-read lists in the functions of
migration 010, or joining a household would strand the rates. A manual rate is shared by default
and private when its author says so. Derived rates reveal nothing the source row does not. No
outbound requests; no real documents needed, fixtures stay synthetic.

## Alternatives considered

- **Convert to francs at import** and store only CHF: statements no longer reconcile, the
  original amount is lost, and a wrong rate is baked into money columns.
- **Store `amount_chf` on each row:** faster, but every new rate or deleted file means
  rewriting bookings. Revisit if the lookup is too slow.
- **External rate service** (ECB, SNB): rejected by the maintainer; an outbound dependency.
- **No conversion, totals per currency:** honest but every budget, insight and chart would need
  one series per currency.
- **One rate per currency, or monthly rates to enter:** the first rewrites history; the second is
  work that statements often already do. Manual rates cover it where they do not.
- **Encode the currency into `accounts.number`:** no migration of the constraint, but breaks
  own-account detection and card assignment.
- **Treat a missing rate as zero or 1:1:** wrong totals that look right.

## Rollout and compatibility

Each step is a PR; `main` never sums mixed currencies, because parsers open last.

1. Migration: `accounts.currency`, the constraint, currency-aware `storeStatement`, dedupe,
   coverage and privacy. No parser emits anything but CHF, so behaviour is unchanged.
2. `fx_rates`, `fx_observations`, `transactions_chf`, row-level security, manual-rate API. Unit and
   database tests for lookup, rounding and privacy.
3. All totals read the view and return `unconverted`; web formatting by currency, the notice and
   the rates page.
4. Balances and balance chart.
5. Receipts and phone events across currencies.
6. Open the sources, one PR each: camt.053, CSV, Yuh (after #208), OCR.

After step 6, parser versions change and a member re-parses the files waiting in review; the
release note says so. Rollback: steps 2-5 are read paths. After a foreign statement is booked, an
older image would add its currency to francs, so this is a breaking upgrade: note it in
`docs/upgrading.md`, and rolling back means restoring the backup.

## Open questions

1. Is 31 days right, or should a stale rate convert but be marked "old"?
2. Should card `Kurs` rates count? They are a card issuer's rate, a few percent from the market.
3. Is showing no insights for a month with a missing rate too strict?
4. Do Yuh exchange legs appear on the same date on both sides, and does the EUR side print
   `Transfer` too? Needs a look at real documents (not committed). If not, pairing needs a
   date window, or Yuh users type rates.
5. Does a zero-movement Yuh section deserve an account of its own, to show a zero balance?
6. Should exchange spread and fees ever be reported as `finance.fees`?
