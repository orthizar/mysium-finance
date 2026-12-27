# camt053

ISO 20022 camt.053 statement XML, any bank. The module is `../camt053.ts`. A file may hold several
statements; each is gated on its own.

The account is in the currency of its balances (CHF, EUR, USD or GBP); balances and entries must all
be in it. The same number in another currency is another account.

Printed totals checked: opening balance (OPBD or PRCD) + booked entries = closing balance (CLBD),
and the file's own entry count and summary totals (`TxsSummry`) where present.

## Tolerances

None.

Fixtures in `fixtures/` are synthetic and dedicated to the public domain under CC0-1.0.
