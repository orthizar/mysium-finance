---
# Text the anonymiser keeps. A phrase of two or more words counts anywhere. A single word counts
# only in a whole line written "^ … $": {d} date, {n} figure, {i} token with a digit ({i+} several),
# {b} IBAN, {y} year, {*} anything (which is not kept). Never a person's name, place or number.
boilerplate:
  - "^ IBAN {b} $"
  - "^ {b} $"
  - "^ Raiffeisenbank $"
  - "^ Anfangssaldo CHF {n} $"
  - "^ Belastungen CHF {n} $"
  - "^ Gutschriften CHF {n} $"
  - "^ Schlusssaldo CHF {n} $"
  - "Kontoabschluss per"
  - "^ Kontoauszug {d} - {d} $"
  - "^ Kontoauszug {d} {d} $"
  - "^ Datum Text Valuta Belastung Gutschrift Saldo CHF $"
  - "^ Datum Text Belastungen Gutschriften Saldo $"
  - "^ Saldovortrag {n} $"
  - "Saldo der Abschlussbuchungen"
  - "^ Saldo per {d} {n} {n} {n} $"
  - "^ Schlusssaldo {n} $"
  - "^ Umsatz {n} {n} $"
  - "Saldo zu Ihren Gunsten"
  - "Freundliche Grüsse"
---
# ch.kontoauszug

A bank's year-end account statement: the Clientis and Valiant "Kontoabschluss" and the Raiffeisen
"Kontoauszug". Recognised by content, since the file names say nothing reliable.

Printed figures checked: opening balance + bookings = closing balance (required); the turnover row
("Saldo per" or "Umsatz") and, where printed, the summary block above the table, for debits and
credits (at least one of the two must be there); the balance printed beside a booking; and one
valid IBAN, read above the table only (below it are payees). The period line is required and every
booking must fall inside it. Rows of 0.00 move no money and are not bookings. A scan is never booked by itself.

Not covered, because they print nothing to check against: the stand-alone "Zins- und
Kapitalausweis" (one balance, one interest figure).

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
