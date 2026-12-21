# postfinance.kk

PostFinance Visa bill (`KK_Abrechnung_*`), including the prepaid overview.

Printed totals checked: the summary row (previous + payments + transactions = new balance), "Total
Zahlungen" and "Total Transaktionen".

## Tolerances

- card bill balance rounded to 5 Rappen: the computed sum is rounded and must then equal the printed
  balance exactly.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
