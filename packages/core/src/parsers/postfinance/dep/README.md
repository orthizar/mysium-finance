---
# Text the anonymiser keeps. A phrase of two or more words counts anywhere. A single word counts
# only in a whole line written "^ … $": {d} date, {n} figure, {i} token with a digit ({i+} several),
# {b} IBAN, {y} year, {*} anything (which is not kept). Never a person's name, place or number.
boilerplate:
  - "^ Transaktionsabrechnung Fondssparplan $"
  - "^ Transaktionsabrechnung Zeichnung $"
  - "^ Transaktionsabrechnung Wiederanlage $"
  - "^ Ausschüttung $"
  - "^ Gebührenbelastung $"
  - "^ Depotauszug per {d} $"
  - "^ E-Steuerauszug {i} $"
  - "^ Datum {d} $"
  - "^ Depot-Nr. {i} $"
  - "^ Depotnummer {i} $"
  - "^ Position Anteile Kurs $"
  - "^ ISIN {i} $"
  - "^ Kurswert {n} $"
  - "^ Kommission {n} $"
  - "^ Total {n} $"
  - "^ Total {n} % $"
  - "^ Ausführung {d} $"
  - "^ Ausschüttung CHF {n} $"
  - "^ Betrag {n} $"
  - "^ Verrechnungssteuer {n} $"
  - "^ Depotgebühren $"
  - "Depotgebühren inkl. MWST"
  - "^ Positionsliste $"
  - "^ Endwert {n} $"
  - "^ Januar {y} {n} $"
  - "^ Februar {y} {n} $"
  - "^ März {y} {n} $"
  - "^ April {y} {n} $"
  - "^ Mai {y} {n} $"
  - "^ Juni {y} {n} $"
  - "^ Juli {y} {n} $"
  - "^ August {y} {n} $"
  - "^ September {y} {n} $"
  - "^ Oktober {y} {n} $"
  - "^ November {y} {n} $"
  - "^ Dezember {y} {n} $"
---
# postfinance.dep

Fund depot documents (`DEP_*`): trades, distributions, custody fees, holdings and the e-tax
statement. Evidence only.

Printed totals checked per layout: "Total" of a trade or distribution, "Depotgebühren inkl. MWST",
the position list total and the performance end value. The e-tax statement only carries its year.

## Tolerances

- units and price are printed rounded: units x price is compared with the printed value within what
  the printed decimals allow.
- custody fee lines rounded one by one, up to half a Rappen each: the bank totals unrounded values.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
