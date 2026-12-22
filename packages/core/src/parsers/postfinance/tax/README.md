---
# Text the anonymiser keeps. A phrase of two or more words counts anywhere. A single word counts
# only in a whole line written "^ … $": {d} date, {n} figure, {i} token with a digit ({i+} several),
# {b} IBAN, {y} year, {*} anything (which is not kept). Never a person's name, place or number.
boilerplate:
  - "^ Zinsabschluss {i} $"
  - "^ Datum Text Gutschrift Lastschrift Saldo $"
  - "^ {d} Kontostand {n} $"
  - "^ IBAN {b} $"
  - "^ Bruttozins {n} $"
  - "^ Bruttozins {n} {n} $"
  - "^ Zins {n} $"
  - "^ Verrechnungssteuer {n} $"
  - "^ Nettozins {n} $"
  - "Kontostand nach Zinsabschluss"
  - "Total Gebühren"
---
# postfinance.tax

Year-end interest and fee closing of an account (`TAX_*`). Evidence only.

Printed figures checked: balance before + net interest = balance after, gross credit - gross debit =
interest, interest - withholding tax = net interest.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
