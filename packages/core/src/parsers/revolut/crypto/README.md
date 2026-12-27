---
boilerplate:
  - "Crypto Account Statement"
  - "^ Revolut Ltd $"
  - "^ Period {d} - {d} $"
  - "Account name"
  - "Account summary"
  - "Portfolio breakdown"
  - "^ Total {*} $"
  - "^ Crypto value"
---
# revolut.crypto

Revolut "Crypto Account Statement". Evidence only: closing positions become holdings (`crypto:SYMBOL`).
The fiat statements appended to the export are not read.

Printed figures checked: opening and closing values against the summary total, the portfolio against
"Crypto value" and against the summary, and per coin opening − out + in = closing (exact decimals).
The transaction and reward lists are not read: their quantities do not add up to the summary's amounts.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
