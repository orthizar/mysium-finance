# revolut.crypto_csv

Revolut's crypto CSV export (`Symbol,Type,Quantity,Price,Value,Fees,Date`). Evidence only: it never
creates a booking. The francs and dollars move on account statements.

## Completeness cannot be checked

The export prints no totals, no balances, no period and no account holder. A file with rows missing
looks exactly like a complete one. Each row is checked against itself; nothing can check that a row
is not missing.

## What each type does

| Type | Quantity held | Imported |
| --- | --- | --- |
| Buy, Buy - Revolut X | up | trade, fee in the fee ledger |
| Sell, Sell - Revolut X | down | trade, fee in the fee ledger |
| Send | down | nothing else (its fee is not imported) |
| Staking reward, Learn reward | up | counted and summed per coin on the document, not valued |
| Stake, Unstake possible | unchanged | nothing |
| Other (`USD`, value only) | unchanged | nothing |

**Stake** moves coins into staking; they are still held. Stake rows follow a buy within seconds, for
all or nearly all of the amount just bought, without a fee, and the amounts staked never exceed what
is held without them. Counting them as an acquisition would count a buy twice. **Unstake possible** is
the notice that coins can be taken out of staking again.

**Other** is dollars paid into Revolut X: the running sum of these rows matches what the dollar buys
there then spend. It is cash, not a coin.

An unknown type or an unreadable row sends the whole file to review.

## The row check

Quantity x price must equal the value within what the three figures are rounded to, or the file goes
to review (see Tolerances for the one exception).

For a coin priced below half a cent the printed price is `0.00` and the check says little.

## Currencies

Trades and fees are stored as printed, in francs or dollars. Dollar figures are converted when read,
at the synced rate of the trade's day (RFC 0012), and marked "converted". Without a rate they are
listed as not converted and are in no franc total.

## Holdings

Only when the uploader ticks **This is my all-time export** on the document (off by default). Then
the quantity per coin is the running total, oldest row first. If any coin ever goes below zero, the
file goes to review and nothing from it is stored.

The export states no value. Holdings are valued by the price sources (a followed coin's Kraken or
entered price); without one they have no value.

### Never counted twice

- The export names no holder, so all exports share one depot, `Revolut Crypto`: **one Revolut crypto
  account per household**. Only the newest all-time export counts, wholly: newest by the time of its
  last row, then by upload. A second person's export therefore replaces the first's when it is newer.
- With a PDF statement of one holder, the export is the same depot: the newer counts, the statement
  on the same day. With statements of two or more holders the export is not counted, since nobody
  can say whose it is. A coin of the export is valued with the newest price known, a statement's
  printed one included.
- Every export keeps its own trades and fees, and each is counted once when read, so deleting or
  unticking one export changes nothing the others hold. Two rows of different files are the same when
  coin, quantity and money agree and their times differ by whole quarter hours within 26 hours (the
  time is printed in the downloader's zone). Rows of one file are never merged.

## Tolerances

- **Revolut X orders: the printed value may be one cent off quantity × price.** Only rows of type
  `Buy - Revolut X` and `Sell - Revolut X`, one cent beyond printed precision. The printed value is
  what is imported: it is what the dollar balance was debited. Revolut does not document this; the
  maintainer accepted it. The document shows how many rows used it.

Fixtures in `fixtures/` are invented and dedicated to the public domain under CC0-1.0.
