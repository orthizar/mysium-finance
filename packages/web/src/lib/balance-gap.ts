// Why a balance chart has nothing to draw: a statement is missing, or only an exchange rate is (RFC 0012).

/** For the daily chart of `month`; `each` are the accounts whose balances cover it. */
export function noBalance(month: string, each: readonly { chf: string | null }[]): { title: string; text: string } {
  return each.some((a) => a.chf === null)
    ? { title: "No total for this month", text: `There is no exchange rate for days of ${month}, so there is no total in CHF. Each account is listed below.` }
    : { title: "No balance for this month", text: `A reconciled account statement covering ${month} is needed.` };
}

/** For the month-end line: `leftOut` of `accounts` accounts have a month-end without a rate. */
export const noMonthEnd = (leftOut: number, accounts: number) =>
  accounts > 0 && leftOut === accounts
    ? "No month-end total: there is no exchange rate for the month-ends of your accounts."
    : "No month-end balance yet. It needs, for every bank account, a statement ending on the last day of the same month.";
