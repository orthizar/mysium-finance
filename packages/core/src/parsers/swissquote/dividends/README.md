---
boilerplate:
  - "Kupon-/Dividenden- und Quellensteuerauszug vom"
  - "vom {d} bis {d}"
  - "^ IBAN {b} $"
  - "Swissquote Bank"
  - "Gesamteinträge in CHF"
---
# swissquote.dividends

Coupon, dividend and withholding-tax statement of Swissquote (and Yuh). Evidence only: each entry is a
distribution in CHF; the money is booked by the account statement.

Printed figures checked: the withholding tax and the net amount of all entries against
"Gesamteinträge in CHF"; per entry gross − tax − costs = net; a foreign gross × rate = CHF gross.

## Tolerances

One Rappen on each of the two totals when there are several entries: each line is rounded on its own while the bank totals unrounded values.
One Rappen on a currency conversion (the printed rate is rounded).

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
