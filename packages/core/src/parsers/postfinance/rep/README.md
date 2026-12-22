---
# Words the anonymiser keeps (whole words or phrases). Never a person's name, place or number.
boilerplate:
  - "PostFinance"
  - "Kontoauszug"
  - "Buchungsnachweis"
  - "IBAN"
  - "Datum"
  - "Text"
  - "Gutschrift"
  - "Lastschrift"
  - "Valuta"
  - "Saldo"
  - "Kontostand"
  - "Total"
  - "Übertrag"
  - "Bitte überprüfen"
  - "Freundliche Grüsse"
  - "Seite"
---
# postfinance.rep

PostFinance account statement (Kontoauszug, `REP_*`), and the single-booking Buchungsnachweis.

Printed totals checked: opening balance + bookings = closing balance, and the "Total" line for
credits and debits. A Buchungsnachweis has no balance; it is a proof and never books.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
