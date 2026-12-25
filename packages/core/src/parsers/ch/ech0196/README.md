# ch.ech0196

Swiss e-tax statement [eCH-0196 V2.2.0](https://www.ech.ch/de/ech/ech-0196/2.2.0), from any
issuer and canton (RFC 0008). Detected by content only. Evidence: never bookings.

The XML is read from a PDF attachment, else from the Macro PDF417 barcode sheets (`source.ts`,
decoded with `zxing-wasm`, pages rendered with `pdftoppm`).

Totals checked, all from the XML itself: statement, bank account list and each account,
securities list, liabilities and expenses, each against the sum of its positions. Positions are
summed exactly and rounded once, half up, to as many decimals as the total is written with. If the
PDF has a text layer, it must also print the total tax value and the gross income.

Excluded from sums, as the standard says: liabilities from the tax value, coins and bullion
(`COINBULL`) from the tax value, retrocessions, lending compensation and negative IUP income from
revenue B. Ambiguous cases end in review.

Refused: any `minorVersion` other than 21 and 22, unknown canton codes and namespaces.

The signature of the XML is not verified.

## Tolerances

Only the expenses total (`totalExpenses` against the sum of the `expense` lines):
expense lines rounded to 5 Rappen, up to 2.5 Rappen each.
That applies only when every line is a multiple of 0.05. Otherwise:
expense lines rounded to the Rappen, up to half a Rappen each.
Zero lines do not count, and the allowance is never 5 Rappen or more in total. The printed total is the figure reported.
Every other total, tax values and holdings included, must match exactly.

Fixtures in `fixtures/` are synthetic, built from the public standard, and dedicated to the public
domain under CC0-1.0. `barcode.json` holds the module rows of Macro PDF417 symbols (13 columns,
35 rows, EC level 4) of its `xml`.
