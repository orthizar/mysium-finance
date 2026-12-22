---
# Text the anonymiser keeps. A phrase of two or more words counts anywhere. A single word counts
# only in a whole line written "^ … $": {d} date, {n} figure, {i} token with a digit ({i+} several),
# {b} IBAN, {y} year, {*} anything (which is not kept). Never a person's name, place or number.
boilerplate:
  - "^ Zinsabschluss {i} $"
  - "^ Datum Text Gutschrift Lastschrift Saldo $"
  - "^ {d} Kontostand {n} $"
  - "^ Kartenkonto {i+} $"
  - "Saldo zu Ihren Gunsten"
  - "^ Datum Text Gutschrift Lastschrift Saldo zu Ihren Gunsten $"
  - "^ Sollzins {i} {n} $"
  - "^ Habenzins {i} {n} $"
---
# postfinance.kk_interest

Card account interest closing (`KK_Zinsabschluss_*`). Evidence only.

The document prints no total to check against; the checks are that the balance and the interest line
were found. It carries no trades or holdings, so the host does not ask for a total.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
