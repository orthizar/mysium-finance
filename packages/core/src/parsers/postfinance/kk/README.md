---
# Text the anonymiser keeps. A phrase of two or more words counts anywhere. A single word counts
# only in a whole line written "^ … $": {d} date, {n} figure, {i} token with a digit ({i+} several),
# {b} IBAN, {y} year, {*} anything (which is not kept). Never a person's name, place or number.
boilerplate:
  - "^ Kartenkonto {i+} $"
  - "^ Rechnungsperiode {d} – {d} $"
  - "^ Übersichtsperiode {d} – {d} $"
  - "Saldo letzte Rechnung"
  - "Saldo letzte Übersicht"
  - "Total Zahlungen"
  - "Total Transaktionen"
  - "Saldo neue Rechnung"
  - "Saldo neue Übersicht"
  - "Total Kartenkonto"
  - "Ihre Zahlungen"
  - "^ Transaktionen $"
  - "^ Buchung Einkauf Betrag in CHF $"
  - "Betrag in CHF"
  - "^ {d} Zahlung {n} $"
  - "^ Kurs {n} vom {d} $"
  - "^ Bearbeitungszuschlag CHF {n} $"
  - "^ Bearbeitungszuschlag {n} % CHF {n} $"
  - "^ Übertrag {n} $"
---
# postfinance.kk

PostFinance Visa bill (`KK_Abrechnung_*`), including the prepaid overview.

Printed totals checked: the summary row (previous + payments + transactions = new balance), "Total
Zahlungen" and "Total Transaktionen".

Francs only: a heading, title or balance line that names another currency fails a check, so that a
foreign statement is never booked as francs.

## Tolerances

- card bill balance rounded to 5 Rappen: the computed sum is rounded and must then equal the printed
  balance exactly.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
