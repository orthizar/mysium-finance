# swissquote.portfolio

Portfolio valuation ("Portfolio-Wertentwicklung") of Swissquote (and Yuh). Evidence only: securities and
coins become holdings (a coin as `crypto:SYMBOL`), cash is left to the account statement.

Printed figures checked: rows against their section totals and against the total assets.

## Tolerances

units, price and rate are printed rounded (positions only; the totals are exact).

A coin's units × price must give its value to the printed decimals. Where half a step of the printed
units is worth more than a Rappen, the coin is stored as `crypto-value:SYMBOL`: the printed value
stays and no newer price applies.

The anonymiser has no rule for this layout yet: do not share a real document; write fixtures by hand with invented values.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
