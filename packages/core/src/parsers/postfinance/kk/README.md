---
# Words the anonymiser keeps (whole words or phrases). Never a person's name, place or number.
boilerplate:
  - "PostFinance"
  - "Kartenkonto"
  - "Rechnungsperiode"
  - "Übersichtsperiode"
  - "Saldo letzte Rechnung"
  - "Saldo letzte Übersicht"
  - "Total Zahlungen"
  - "Total Transaktionen"
  - "Saldo neue Rechnung"
  - "Saldo neue Übersicht"
  - "Total Kartenkonto"
  - "Total"
  - "Ihre Zahlungen"
  - "Transaktionen"
  - "Buchung"
  - "Einkauf"
  - "Betrag in CHF"
  - "Zahlung"
  - "Kurs"
  - "vom"
  - "Bearbeitungszuschlag"
  - "Übertrag"
  - "Seite"
  - "Visa"
---
# postfinance.kk

PostFinance Visa bill (`KK_Abrechnung_*`), including the prepaid overview.

Printed totals checked: the summary row (previous + payments + transactions = new balance), "Total
Zahlungen" and "Total Transaktionen".

## Tolerances

- card bill balance rounded to 5 Rappen: the computed sum is rounded and must then equal the printed
  balance exactly.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
