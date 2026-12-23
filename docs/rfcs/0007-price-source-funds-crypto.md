# RFC 0007: Price source for funds and crypto

- Status: Accepted (2026-12-22)
- Author: AI-drafted (Claude Code), for maintainer review
- Date: 2026-12-22
- Roadmap issue: #15
- Milestone: 0.5

## Decision

Accepted by the maintainer on 2026-12-22. Where the proposal below differs, this section holds.

- **Funds:** prices come only from holdings statements, manual entry and CSV import. No fund price
  API and no EODHD adapter; `FINANCE_PRICES_FUNDS` and `FINANCE_EODHD_API_KEY` do not exist. #15's
  "funds update daily" is therefore not met by a feed: a fund price is as new as what was entered,
  and is marked stale after 8 days.
- **Crypto:** Kraken's public ticker, opt-in with `FINANCE_PRICES_CRYPTO=kraken` (default `off`),
  every 15 minutes. `AssetPairs` and `Ticker` are requested without a `pair` parameter, so Kraken
  learns the server's address and not the coins. Kraken's terms (see below) remain the operator's
  to check. The ticker carries no trade time: a price counts only for a pair that is `online` with
  at least 24 trades in the last 24 hours, so a rarely traded coin does not look fresh.
- **Unit prices** are exact decimals (`numeric(28,10)`, because some coins cost fractions of a
  Rappen) in CHF only, so no currency conversion is needed. Values are integer Rappen. A statement
  price in another currency is valued with the statement's own CHF value.
- **History:** one price per instrument, day and source. Manual beats CSV beats Kraken on a day.
- **Until the Revolut crypto work,** there are no crypto positions: a household follows coins and
  sees their prices, without a value.
- **Scheduling:** a tick in the worker finds due households with `price_households_due` and fetches
  once for all of them. No `jobs` rows: they would add 96 a day per household and never be pruned.

## Summary

A small price-provider interface, a `prices` table and a scheduled job that values holdings.
No network price source is on by default. The proposal is: prices from documents and manual entry
always; Kraken's public ticker as the opt-in crypto source; EODHD with the operator's own key as
the opt-in fund source.

## Motivation

`holdings` carry only the price printed on the last holdings statement, so values go stale for
months. #15 asks for daily fund and 15-minute crypto prices, a configurable source and visible
failures. No free source with clear terms for Swiss fund NAVs was found, so the choice has legal
and privacy consequences and belongs to the maintainer.

## Source options

Terms were read on 2026-12-22 and can change. This is not legal advice.

| Source | Covers | Terms that matter | Instance sends |
|---|---|---|---|
| Statement prices, manual entry, CSV | all | none | nothing |
| [Kraken public ticker](https://docs.kraken.com/api/docs/rest-api/get-ticker-information/) | crypto, no key | non-personal commercial use of public data needs [prior permission](https://docs-legacy.kraken.com/api/docs/guides/global-intro/) (legacy docs page) | IP; with no `pair` parameter it returns all pairs, so not even the assets held |
| [CoinGecko](https://www.coingecko.com/en/api_terms) | crypto, key for Demo | "Powered by Coingecko" attribution; cache refreshed at least every 24 h; clause 6.2 disallows copying or storing data; delete all data on termination | IP, key, asset ids |
| [EODHD](https://eodhd.com/financial-apis/terms-conditions), own key | funds by ISIN, including Swiss ones listed under [`EUFUND`](https://eodhd.com/financial-apis-blog/new-european-funds-data) | private users may store data for non-commercial use; no redistribution, display or shared account access, "including within groups"; [free plan](https://eodhd.com/pricing) is 20 calls a day | IP, key, ISINs |
| [Swiss Fund Data](https://www.swissfunddata.ch/sfdpub/en/legal-disclaimer) (SIX) | Swiss funds, no API found | use for public or commercial purposes needs written consent; scraping ban is worded for professional distributors | IP, ISINs |
| [Yahoo Finance](https://legal.yahoo.com/us/en/yahoo/terms/product-atos/apitnc/index.html), unofficial | most | no official finance API; Yahoo's API terms restrict automated access by other means | IP, symbols |
| [ESTV Kursliste](https://www.estv.admin.ch/de/kurslisten-ictax) | tax-relevant securities | mainly year-end tax values; the [federal legal notice](https://www.admin.ch/de/rechtliches) requires written consent to reproduce | nothing per holding (whole list) |

Not verified: that EODHD's free plan serves `EUFUND` prices and that it has the funds a given user
holds; that Kraken lists a CHF pair for a given coin. Both are checked before implementation.

For currency conversion, [ECB reference rates](https://www.ecb.europa.eu/services/disclaimer/html/index.en.html)
are free to reuse with the ECB named as source, and are fetched as one file with no holdings data.

## Design

```ts
export interface PriceSource {
  id: "kraken" | "eodhd";
  kinds: ("fund" | "crypto")[];
  latest(ids: string[], signal: AbortSignal): Promise<Quote[]>;
}
export interface Quote { id: string; price: string /* exact decimal */; currency: string; asOf: string }
```

- **Instruments** are `isin:CH…` or `crypto:BTC`. Crypto positions themselves come from the
  Revolut crypto work in 0.5 and are not designed here.
- **`prices`**: `household_id, instrument, as_of, price numeric(18,6), currency, source,
  fetched_at`, unique per household, instrument, time and source. Under forced row-level security
  like every household table. A global table would be smaller but breaks that rule.
- **Money stays exact.** A unit price is `numeric`, as in `trades.price`. A value is computed in
  SQL as `round(units × price × fx)` to integer Rappen; no floats at any step, and provider JSON
  numbers are read as their literal text.
- **Retention:** one price per instrument per day is kept; intraday crypto rows are replaced.
- **Scheduling:** the worker asks a new `security definer` function for household ids with
  instruments due (crypto 15 min, funds 24 h) and enqueues a `prices` job for each. The
  definer-function list pinned by the tests changes with it.
- **Visible failures:** `price_status` keeps last success and last error per instrument. The UI
  shows the source and date of every value and marks stale ones. A failed fetch keeps the last
  price; it never writes zero.
- Prices never create bookings, and totals from statements are untouched.

Configuration: `FINANCE_PRICES_CRYPTO` (`off` default, `kraken`), `FINANCE_PRICES_FUNDS`
(`off` default, `eodhd`), `FINANCE_EODHD_API_KEY` or `_FILE`.

## Security and privacy

A network source learns the server's IP address and, except for whole-list fetches, which
instruments the instance holds. Units, values and account numbers are never sent. Requests are
batched across households, so the provider cannot tell them apart. Provider hosts are fixed in
code, responses are size-limited and validated, and keys are never logged. Tests use recorded
synthetic responses.

## Alternatives considered

- **Scraping Swiss Fund Data or Yahoo.** Unclear or restrictive terms; breaks without notice.
- **CoinGecko as the crypto default.** Its storage clause sits badly with keeping a price history.
- **A key shipped with the project.** Every provider here licenses the key holder, not our users.
- **A price relay run by the project.** A hosted service (non-goal) and redistribution.

## Rollout and compatibility

One migration (two tables, one function). With both settings `off` nothing is fetched. Turning a
source off keeps stored prices, shown as stale.

## Open questions

None; see Decision.

## Provider research (checked 2026-12-22, not legal advice)

This corrects the text above where they differ.

- No source was found that clearly offers free, licensed, ISIN-keyed prices for Swiss funds including PostFinance funds.
- [EODHD](https://eodhd.com/financial-apis/terms-conditions): Swiss coverage of `EUFUND` is not shown by the cited [2019 post](https://eodhd.com/financial-apis-blog/new-european-funds-data); treat it as unverified. Its terms forbid account sharing including within groups.
- [Twelve Data](https://twelvedata.com/terms): PostFinance funds appear on its pages (search snippets only); terms are framed as business use and require deletion after termination.
- [Swiss Fund Data](https://www.swissfunddata.ch/sfdpub/en/legal-disclaimer): best Swiss coverage, no API found, public or commercial use needs written consent.
- [Kraken](https://docs-legacy.kraken.com/api/docs/guides/global-intro/): free, no key, several CHF pairs; storage terms not found.
- [CoinGecko](https://www.coingecko.com/en/api_terms): free quota is enough, but its terms bar storing the data.
- OpenFIGI maps identifiers only; it has no prices.

Recommendation: ship statement, manual and CSV prices for funds and opt-in Kraken for crypto. Before building a fund adapter, test the real ISINs on free EODHD and Twelve Data keys and ask the provider that passes whether household use is allowed.
