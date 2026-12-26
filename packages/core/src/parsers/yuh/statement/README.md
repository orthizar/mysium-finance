---
# Text the anonymiser keeps. A phrase of two or more words counts anywhere. A single word counts
# only in a whole line written "^ … $": {d} date, {n} figure, {i} token with a digit ({i+} several),
# {b} IBAN, {y} year, {p} page number (kept), {*} anything (which is not kept). Never a person's
# name, place or number.
boilerplate:
  - "^ Kontoauszug vom {d} bis {d} $"
  - "^ Kontoauszug $"
  - "^ KONTOAUSZUG $"
  - "^ Vom {d} bis {d} $"
  - "^ Vom {d} $"
  - "^ Bis {d} $"
  - "^ Währung CHF $"
  - "^ Währung EUR $"
  - "^ Währung USD $"
  - "Konto Nr."
  - "^ IBAN : {b} $"
  - "^ Konto {b} Gland, {d} $"
  - "Dokument erstellt am"
  - "Die Bankdienstleistungen für Yuh werden von Swissquote Bank AG erbracht,"
  - "^ {*} Seite {p} / {p} $"
  - "Datum Art der Kontobewegung Referenz Belastung Gutschrift Valutadatum Saldo in"
  - "^ Datum Information Referenz Belastung Gutschrift Valuta- Saldo $"
  - "^ datum $"
  - "KONTOAUSZUG in"
  - "Kontoauszug in"
  - "^ Dein Kontoauszug {*} $"
  - "^ IBAN : {b} Vom {d} bis {d} $"
  - "^ DATUM INFORMATION REFERENZ BELASTUNG GUTSCHRIFT VALUTA-DATUM SALDO (CHF) $"
  - "^ DATUM INFORMATION REFERENZ BELASTUNG GUTSCHRIFT VALUTA-DATUM SALDO (USD) $"
  - "^ DATUM INFORMATION REFERENZ BELASTUNG GUTSCHRIFT VALUTA-DATUM SALDO (EUR) $"
  - "^ {d} Anfangsbestand {n} $"
  - "^ {d} Schlussbilanz {n} $"
  - "Endsaldo aufgeteilt auf alle Währungen"
  - "Die vorliegende Benachrichtigung"
  - "für Yuh-Konten"
  - "Zahlung an"
  - "Saldo per"
  - "Neuer Saldo"
  - "Saldo Übertrag"
  - "Total Belastung"
  - "Total Gutschrift"
  - "Total belastung"
  - "Total gutschrift"
  - "^ Total CHF {n} $"
  - "^ Total EUR {n} $"
  - "^ Total USD {n} $"
  - "Zahlung mit Debitkarte -"
  - "TWINT booking id"
  - "^ Transfer - {*} $"
  - "^ {d} Transfer - {*} $"
  - "^ Kauf - {*} $"
  - "^ {d} Kauf - {*} $"
  - "^ Verkauf - {*} $"
  - "^ {d} Verkauf - {*} $"
  - "^ Dividende - {*} $"
  - "^ {d} Dividende - {*} $"
  - "^ {d} Transfer {i} {n} {d} {n} $"
  - "^ {d} Habenzinsen {n} {d} {n} $"
---
# yuh.statement

Yuh account statement (Kontoauszug, issued by Swissquote Bank AG, `CP_REL*`): the monthly
statement of one currency, and the overview with a section per currency in both of its prints
("Gesamtübersicht", and "Dein Kontoauszug" with headings in mixed case).

## Printed totals checked

For every currency section: opening balance + bookings = closing balance, the debit total, the
credit total, every row's running balance, and every "Saldo Übertrag" against the next page. An
overview prints the closing balance twice; both must agree, also with the list on page 1 where
there is one, and an opening row must repeat the section's opening balance. The pages must be numbered and
complete, and a line in a table that is not understood fails the statement.

## What books

Only Swiss francs, as the data model holds no other currency. A monthly statement in EUR or USD
fails the currency check and waits in review. An overview books its CHF section; its other
sections are checked (a mismatch fails the document) and left out.

A monthly statement and an overview print the same bookings wrapped differently, so a second Yuh
statement over an already booked period is kept in review (`server/src/statements.ts`).

## Booking texts

- Card payments: the merchant as printed; "Zahlung mit Debitkarte" goes to the details.
- Transfers: the counterparty; the full line, with its IBAN, goes to the details, so that a
  transfer to or from one's own account at another bank is recognised.
- `Kauf - …` / `Verkauf - …` are securities (filed as savings), `Dividende - …` and
  `Habenzinsen` are income.
- A bare `Transfer` moves money between the account's own currencies.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
