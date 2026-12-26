---
boilerplate:
  - "Zinsabrechnung vom {d} bis zum {d}"
  - "^ IBAN : {b} - Währung : {*}"
  - "^ Datum Habenzins Sollzins"
  - "^ Total {*} $"
  - "^ Kontostand {n} $"
  - "Swissquote Bank"
---
# swissquote.interest

Interest statement of Swissquote (and Yuh), one page per currency. Evidence only.

Printed figures checked per page: each column against "Total", credit − debit = net interest, net − withholding
tax = total, and for foreign currencies total × rate = CHF. "Kontostand" has nothing to be checked against.

## Tolerances

One Rappen on the conversion: the CHF figure is rounded and the printed rate has five decimals.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
