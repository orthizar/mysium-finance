---
# Text the anonymiser keeps. A phrase of two or more words counts anywhere. A single word counts
# only in a whole line written "^ … $": {d} date, {n} figure, {i} token with a digit ({i+} several),
# {b} IBAN, {y} year, {*} anything (which is not kept). Never a person's name, place or number.
boilerplate:
  - "Valiant Bank AG"
  - "^ IBAN {b} $"
  - "^ {b} $"
  - "^ Datum Text Valuta Belastung Gutschrift Saldo CHF $"
  - "^ Saldovortrag {n} $"
  - "Freundliche Grüsse"
  - "^ Anfangssaldo CHF {n} $"
  - "^ Belastungen CHF {n} $"
  - "^ Gutschriften CHF {n} $"
  - "^ Schlusssaldo CHF {n} $"
  - "Kontoabschluss per"
  - "^ Kontoauszug {d} - {d} $"
  - "Saldo der Abschlussbuchungen"
  - "^ Saldo per {d} {n} {n} {n} $"
  - "^ Schlusssaldo {n} $"
---
# valiant.kontoauszug

Valiant's year-end account closing ("Kontoabschluss"). Recognised by "Valiant Bank AG" or valiant.ch
above the table.

Printed figures checked: opening balance + bookings = closing balance (required); the turnover row
and, where printed, the summary block above the table, for debits and credits (at least one of the
two must be there); the balance printed beside a booking; and one valid IBAN, read above the table
only (below it are payees). The period line is required and every booking must fall inside it. Rows
of 0.00 move no money and are not bookings. A scan is never booked by itself. The table reader is
shared (`../../bank-statement.ts`).

Francs only: a heading, title or balance line that names another currency fails a check, so that a
foreign statement is never booked as francs.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
