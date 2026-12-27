# RFC 0012: Foreign-currency accounts

- Status: Accepted (2026-12-27). Implemented: steps 1 to 6.
- Author: @orthizar
- Date: 2026-12-26
- Roadmap issue: #207
- Milestone: 0.4

## Summary

A booking is stored in its account's own currency, in that currency's minor unit, and reconciles
in that currency. Francs are computed when a total is read, from daily ECB reference rates synced
from [Frankfurter](https://frankfurter.dev) (free, open source, no key, self-hostable) and stored
in a rate history table. A member's own rate overrides the synced one. An amount without a rate is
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
| `fx_rates` (new) | manual rates: `household_id, private_to, currency, as_of date, rate numeric(20,10) > 0` (CHF per 1 unit) |
| `fx_history` (new) | synced rates, instance-wide: `currency, date, rate, published_on`, primary key `(currency, date)` |

Existing rows are all CHF and get the default. No amount, dedupe key or user input changes.

### Parsers

`ParsedStatement` gains `currency`; `ParsedTxn.currency` widens from the literal `"CHF"`. The host
requires the two to agree. Printed-total checks are unchanged and run in the statement's currency.

- **camt.053:** take `Ccy` from the balances; keep a check that balances and all entries share one
  supported currency.
- **CSV:** `CsvMapping.currency` accepts the allow-list. One mapping, one currency.
- **Yuh:** one `ParsedStatement` per currency section, each with its own checks; one failing
  section still fails the whole file. A section with no movement and zero balances
  opens no account; an existing account of that number and currency records it as covering its period,
  also when the account is opened later.
- **OCR/model suggestions:** same allow-list instead of "currency is CHF".
- **PostFinance card:** unchanged. The bill is in francs; `fx` already keeps the foreign amount.

### Identity, dedupe, coverage

The account segment of a dedupe key stays `<number>` for CHF and becomes `<number>/EUR`
otherwise, so stored keys and `settle`'s `split("|")` keep working. `coverageOf`, its advisory
lock and `foreignAccount` go by number *and* currency, with one exception: privacy is a property
of the number. A new currency under an existing number inherits its `private_to`, and a private
number stays closed to other members in every currency. Making an account private or shared
applies to all its currencies. `keep-user-data.ts` compares accounts by number and currency.

### Rate sync

On by default. Three environment settings, all in `.env.example`: `FX_SYNC=off` stops all requests;
`FX_API_URL` (default `https://api.frankfurter.dev`) points at a self-hosted instance
(`lineofflight/frankfurter`, port 8080); `FX_PROVIDER` (default `ECB`) names the rate source
Frankfurter is asked for.

The worker asks, per currency,
`GET /v2/rates?providers=<FX_PROVIDER>&base=EUR&quotes=CHF&from=...&to=...`, which returns
`[{"date","base","quote","rate"}]` with `rate` in CHF per unit of `base`. A provider is always
named: without one v2 blends many sources, with different figures and weekend dates. The history
records which provider each row came from; changing `FX_PROVIDER` affects only days not yet stored.

- Only the currency and a date range leave the instance (and, as with any request, its address).
- `fx_history` has one row per **calendar** day. ECB publishes on TARGET working days only, so
  weekends and holidays are stored with the last published rate and its date in `published_on`.
  The request starts 10 days early to have that rate.
- A day is stored only once the response holds a publication on or after it. Today before the
  afternoon publication, or a weekend not yet followed by a working day, is asked again later.
  A stored day is never fetched again or changed.
- The range per currency runs from the earliest foreign booking or statement date in the instance
  to today. The worker learns those earliest dates across households through a `security definer`
  function that returns currency and date only, like `price_households_due`.
- It runs daily and after an import that needs older dates, in yearly chunks. A failed or
  malformed answer (wrong pair, rate not positive) stores nothing, is retried by the job queue and
  shows on the jobs screen.

### Which rate applies

For a booking or balance in currency C on date D, the candidates are manual rates (dated `as_of`)
and `fx_history` rows (dated `published_on`) in the 10 days up to and including D. The newest date
wins; on the same date the manual rate wins.

- A manual rate therefore overrides the synced rate of its day, and of the weekend or holiday
  that carries that day, until ECB publishes again.
- 10 days: the longest ordinary ECB gap (Easter, Christmas) is about five, so a sync may also fail
  for a few days without figures going missing. After that, newer amounts are unconverted, not
  converted at an ever older rate. Later rates are never applied backwards.
- With sync off or failing, stored rates stay in use for their dates, and a manual rate covers the
  10 days from its date.
- Only shared manual rates, or ones private to the same person as the row, are candidates. A shared
  booking thus converts the same for every member, and a private rate cannot show in a shared total.

This is one SQL lateral join, exposed as a view `transactions_chf` (`amount_chf` null when there
is no rate) that every total reads. It is computed on read, so a new or changed rate corrects past
figures at once. Rates printed on statements, including PostFinance card bills, are not used.
The rates page shows each currency's newest synced date and the last sync error.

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
| Insights | computed in CHF. Unconverted amounts are left out, of the month and of the baseline months; facts are still shown, with a note naming what is missing |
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
and private when its author says so.

`fx_history` holds public figures and has no household: members may read it, only the worker writes.
Its rows can show that someone on the instance holds a currency, not who or how much. Storing it per
household would hide that and fetch the same dates again.

The sync is a new outbound request, on by default, carrying currencies and date ranges but no
amounts, accounts or identifiers. Say so in the PR, the README and `docs/upgrading.md`, with
`FX_SYNC=off`. No real documents needed, fixtures stay synthetic; tests use a fake server.

## Alternatives considered

- **Convert to francs at import** and store only CHF: statements no longer reconcile, the
  original amount is lost, and a wrong rate is baked into money columns.
- **Store `amount_chf` on each row:** faster, but every new rate or deleted file means
  rewriting bookings. Revisit if the lookup is too slow.
- **Only rates from statements and manual entry** (the first draft): no outbound request, but most
  dates have no rate and members would type them.
- **Card bill rates** (PostFinance `Kurs`): the issuer's rate, not the market's.
- **The rate of one's own currency exchange** above the synced one: it includes that exchange's spread.
- **Frankfurter's default blend:** more sources, but not the ECB figure people can check.
- **ECB's files directly:** no third party between, but another format and cross rates to compute;
  Frankfurter can be self-hosted.
- **No conversion, totals per currency:** honest but every budget, insight and chart would need
  one series per currency.
- **One rate per currency:** rewrites history.
- **Fetch on demand while reading a total:** a page load would wait on, and fail with, another server.
- **Encode the currency into `accounts.number`:** no migration of the constraint, but breaks
  own-account detection and card assignment.
- **Treat a missing rate as zero or 1:1:** wrong totals that look right.

## Rollout and compatibility

Each step is a PR; `main` never sums mixed currencies, because parsers open last.

1. Migration: `accounts.currency`, the constraint, currency-aware `storeStatement`, dedupe,
   coverage and privacy. No parser emits anything but CHF, so behaviour is unchanged.
2. `fx_rates`, `fx_history`, `transactions_chf`, row-level security, manual-rate API. Unit and
   database tests for lookup, rounding and privacy. Then, as its own PR, the sync job and settings.
3. All totals read the view and return `unconverted`; web formatting by currency, the notice and
   the rates page.
4. Balances and balance chart.
5. Receipts and phone events across currencies. Linking a payment confirmation to its booking
   compares the currency too, not only date and amount.
6. Open the sources, one PR each: camt.053, CSV, Yuh (after #208), OCR.

After step 6, parser versions change and a member re-parses the files waiting in review; the
release note says so. Rollback: the upgrade is breaking from step 1 on. Its migration replaces the
unique key on `accounts`, so an older image can no longer import statements; and after a foreign
statement is booked, it would add that currency to francs. Note it in `docs/upgrading.md`; rolling
back means restoring the backup. Steps 2-5 are read paths.

A booking's currency is not always its account's: a phone event can already create a booking in
another currency on a CHF account. No step may assume the two are equal.

## Decided

1. A Yuh section with no movement and zero balances gets no account of its own. Where the account
   exists it still records the period, or a EUR card payment the bank booked in francs would count
   twice beside its phone event.
2. No spread is estimated from an exchange and reported as a fee.
