---
# Words the anonymiser keeps (whole words or phrases; "^" only at the start of a line). Never a person's name, place or number.
boilerplate:
  - "PostFinance"
  - "Transaktionsabrechnung"
  - "Fondssparplan"
  - "Zeichnung"
  - "Wiederanlage"
  - "Ausschüttung"
  - "Gebührenbelastung"
  - "Depotauszug"
  - "E-Steuerauszug"
  - "per"
  - "Datum"
  - "Depot-Nr."
  - "Depotnummer"
  - "Position"
  - "Anteile"
  - "Kurs"
  - "ISIN"
  - "Kurswert"
  - "Kommission"
  - "Total"
  - "Ausführung"
  - "Betrag"
  - "Verrechnungssteuer"
  - "Depotgebühren"
  - "Depotgebühren inkl. MWST"
  - "^Januar"
  - "^Februar"
  - "^März"
  - "^April"
  - "^Mai"
  - "^Juni"
  - "^Juli"
  - "^August"
  - "^September"
  - "^Oktober"
  - "^November"
  - "^Dezember"
  - "Positionsliste"
  - "Endwert"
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
