---
# Text the anonymiser keeps. A phrase of two or more words counts anywhere. A single word counts
# only in a whole line written "^ … $": {d} date, {n} figure, {i} token with a digit ({i+} several),
# {b} IBAN, {y} year, {*} anything (which is not kept). Never a person's name, place or number.
boilerplate:
  - "^ Lohnausweis {*}"
  - "Certificat de salaire"
  - "^ Zeitraum {d} - {d} $"
  - "^ E {d} {d} $"
  - "^ E {d} - {d} $"
  - "^ {d} bis {d} $"
  - "^ 1. Lohn {n} $"
  - "^ 2.3 Andere {n} $"
  - "^ 3. Unregelmässige Leistungen {n} $"
  - "^ 8. Bruttolohn total {n} $"
  - "^ 9. AHV/IV/EO/ALV {n} $"
  - "^ 10.1 BVG ordentlich {n} $"
  - "^ 11. Nettolohn {n} $"
  - "^ 1. {*} {n} $"
  - "^ 2. {*} {n} $"
  - "^ 3. {*} {n} $"
  - "^ 4. {*} {n} $"
  - "^ 5. {*} {n} $"
  - "^ 6. {*} {n} $"
  - "^ 7. {*} {n} $"
  - "^ 8. {*} {n} $"
  - "^ 9. {*} {n} $"
  - "^ 10. {*} {n} $"
  - "^ 11. {*} {n} $"
  - "^ 12. {*} {n} $"
  - "^ 13. {*} {n} $"
  - "^ 14. {*} {n} $"
  - "^ 15. {*} {n} $"
  - "^ 2.1 {*} {n} $"
  - "^ 2.2 {*} {n} $"
  - "^ 2.3 {*} {n} $"
  - "^ 10.1 {*} {n} $"
  - "^ 10.2 {*} {n} $"
  - "^ 13.1.1 {*} {n} $"
  - "^ 13.1.2 {*} {n} $"
---
# ch.lohnausweis

Swiss salary certificate (Lohnausweis, form 11), from any employer. Evidence only.

Printed totals checked: Ziffer 1 to 7 = gross (8), gross - deductions (9, 10) = net (11).

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
