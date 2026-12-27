# csv

A bank's CSV export, read by a user's mapping. The module is `../csv.ts`.

Printed totals checked: the export's own opening and closing balance, read from cells outside the
booking rows, plus the running balance after every row.

The mapping names the export's currency (CHF, EUR, USD or GBP; CHF when absent). The file itself is
not asked: exports of one account in two currencies need two mappings, and because both match the
account, the upload has to say which one is meant.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
