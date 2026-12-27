# csv

A bank's CSV export, read by a user's mapping. The module is `../csv.ts`.

Printed totals checked: the export's own opening and closing balance, read from cells outside the
booking rows, plus the running balance after every row.

The mapping names the export's currency (CHF, EUR, USD or GBP; CHF when absent). It can also say
where the file states it: a cell outside the booking rows (`currencyAnchor`) or a column
(`columns.currency`). A file that states another currency is not booked.

Without such a check, a file waits in review when the account could be in another currency (another
mapping reads it in one, or the account exists in one) until the uploader picks the mapping. A picked
mapping that has since been deleted also sends the file to review.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
