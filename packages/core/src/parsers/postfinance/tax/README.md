---
# Words the anonymiser keeps (whole words or phrases). Never a person's name, place or number.
boilerplate:
  - "PostFinance"
  - "Zinsabschluss"
  - "IBAN"
  - "Datum"
  - "Text"
  - "Gutschrift"
  - "Lastschrift"
  - "Saldo"
  - "Kontostand"
  - "Kontostand nach Zinsabschluss"
  - "Bruttozins"
  - "Zins"
  - "Verrechnungssteuer"
  - "Nettozins"
  - "Total Gebühren"
---
# postfinance.tax

Year-end interest and fee closing of an account (`TAX_*`). Evidence only.

Printed figures checked: balance before + net interest = balance after, gross credit - gross debit =
interest, interest - withholding tax = net interest.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
