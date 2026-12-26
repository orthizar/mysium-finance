---
# Text the anonymiser keeps. A phrase of two or more words counts anywhere. A single word counts
# only in a whole line written "^ … $": {d} date, {n} figure, {i} token with a digit ({i+} several),
# {b} IBAN, {y} year, {*} anything (which is not kept). Never a person's name, place or number.
boilerplate:
  - "^ Leistungsabrechnung $"
  - "^ Belegnummer {i} Leistung Nr. {i} $"
  - "^ Versicherte Person {*}"
  - "^ Behandlung {d} - {d} $"
  - "^ Rechnung {*} $"
  - "^ Datum/Nr. {d} / {i} $"
  - "^ Betrag Franchise Selbst- Nicht versicherter Unsere Ihr Anteil $"
  - "^ behalt Betrag Leistung $"
  - "Total Rechnung CHF"
  - "Total CHF"
  - "Zu Ihren Gunsten"
  - "Zu unseren Gunsten"
  - "^ Übersicht Kostenbeteiligung {*}"
  - "^ KVG Betrag bereits in Abzug gebracht $"
  - "(inkl. dieser Abrechnung)"
  - "^ Franchise {n} {n} $"
  - "^ Selbstbehalt {n} {n} $"
  - "Den Betrag von CHF"
  - "werden wir auf Ihr Konto"
  - "bei der"
---
# visana.leistungsabrechnung

A benefit statement of the health insurer: one block per claim, a summary of the payments and an
overview of the year's franchise and co-pay. Evidence only.

Read: per document the billed amounts, the insurer's share, franchise, co-pay (Selbstbehalt), the
amount not covered, your share, what was paid to you or is owed, the treatment dates, and the
franchise and co-pay used so far against their maximum. Names, numbers, providers and treatments
are not kept.

Checked: per claim, invoice total = Total CHF, the lines add up to every total printed, invoice =
cost share + insurer, your share = cost share, the payment matches the table; the summary lists
every claim and its totals and net payment agree with the claims.

Tiers: the statement does not name it. "Zu Ihren Gunsten" (the insurer pays you) is read as tiers
garant, "Zu unseren Gunsten" (you pay the insurer) as tiers payant. Only tiers garant has been seen
on a real document; the payant reading, a non-zero franchise or uncovered amount and more than one
insured person are untested assumptions, gated by the same totals.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
