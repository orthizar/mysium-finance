---
# Text the anonymiser keeps. A phrase of two or more words counts anywhere. A single word counts
# only in a whole line written "^ … $": {d} date, {n} figure, {i} token with a digit ({i+} several),
# {b} IBAN, {y} year, {*} anything (which is not kept). Never a person's name, place or number.
boilerplate:
  - "^ Kontoauszug {d} - {d} $"
  - "^ Buchungsnachweis $"
  - "^ IBAN {b} $"
  - "^ Datum Text Gutschrift Lastschrift Valuta Saldo $"
  - "^ Kontostand {n} $"
  - "^ {d} Kontostand {n} $"
  - "^ Total {n} {n} $"
  - "^ {d} Total {n} {n} $"
  - "^ Übertrag {n} $"
  - "Bitte überprüfen"
  - "Freundliche Grüsse"
---
# postfinance.rep

PostFinance account statement (Kontoauszug, `REP_*`), and the single-booking Buchungsnachweis.

Printed totals checked: opening balance + bookings = closing balance, and the "Total" line for
credits and debits. A Buchungsnachweis has no balance; it is a proof and never books.

Francs only: a heading, title or balance line that names another currency fails a check, so that a
foreign statement is never booked as francs.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
