---
# Text the anonymiser keeps. A phrase of two or more words counts anywhere. A single word counts
# only in a whole line written "^ … $": {d} date, {n} figure, {i} token with a digit ({i+} several),
# {b} IBAN, {y} year, {*} anything (which is not kept). Never a person's name, place or number.
boilerplate:
  - "^ LEISTUNGSABRECHNUNG {*} $"
  - "^ Leistungsabrechnung Rechnungsbetrag Ihr Anteil Anteil {*} Saldo $"
  - "^ {*} CHF CHF CHF CHF $"
  - "^ {*} vom {d} {n} {n} {n} {n} $"
  - "Leistung aus Zusatzversicherung nach VVG:"
  - "^ {*} CHF {n} $"
  - "^ Nicht versichert CHF {n} $"
  - "^ Franchise CHF {n} $"
  - "^ Selbstbehalt CHF {n} $"
  - "^ Spitalbeitrag CHF {n} $"
  - "^ Total {*} {n} {n} {n} {n} $"
  - "Total zu Ihren Gunsten"
  - "Saldo zu Ihren Gunsten"
  - "Gutschrift auf Konto:"
---
# swica.leistungsabrechnung

A summary table of benefits: per invoice the amount, your share, the insurer's share and the
balance, with a breakdown by product. Evidence only.

Read: the billed amounts, the insurer's share, your share and its parts (Franchise, Selbstbehalt,
Nicht versichert), what was paid to you and the invoice dates. Names, numbers, providers and
products are not kept.

Checked: per invoice, amount = your share + insurer, balance = insurer share, the cost-share lines
add up to your share and the product lines to the insurer's; each person's total and the grand
total add up, and the balance equals the insurer's total.

Only a reimbursement to you (tiers garant, "zu Ihren Gunsten") is known. A statement with another
layout does not reconcile. The document prints no franchise progress, so none is read.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
