---
# Text the anonymiser keeps. A phrase of two or more words counts anywhere. A single word counts
# only in a whole line written "^ … $": {d} date, {n} figure, {i} token with a digit ({i+} several),
# {b} IBAN, {y} year, {*} anything (which is not kept). Never a person's name, place or number.
boilerplate:
  - "^ Zahlungsbestätigung $"
  - "^ Datum {d} $"
  - "^ Empfänger Betrag $"
  - "^ Empfänger Währung Betrag $"
  - "^ Total {n} $"
  - "^ Total CHF {n} $"
  - "^ Preis {n} $"
---
# postfinance.cre

E-Finance payment confirmation (`CRE_*`, Zahlungsbestätigung). Evidence only.

Printed total checked: payments = "Total".

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
