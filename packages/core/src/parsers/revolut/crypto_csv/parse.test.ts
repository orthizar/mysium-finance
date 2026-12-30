import { expect, test } from "bun:test";
import { parseRevolutCryptoCsv } from "./index";

// Invented figures. The one documented tolerance: a cent on Revolut X rows, the printed value imported.
const csv = (...rows: string[]) => ["Symbol,Type,Quantity,Price,Value,Fees,Date", ...rows, ""].join("\n");
const usd = (type: string, value: string) => `ETH,${type},0.01000000,"$3,000.00",$${value},$0.02,"Apr 4, 2025, 10:00:00 AM"`;
const chf = (type: string, value: string) => `ETH,${type},0.01000000,"3,000.00 CHF",${value} CHF,0.02 CHF,"Apr 4, 2025, 10:00:00 AM"`;

for (const [type, value, total] of [["Buy - Revolut X", "29.99", -3001], ["Buy - Revolut X", "30.01", -3003], ["Sell - Revolut X", "29.99", 2997]] as const) {
  test(`${type} one cent off (${value}) imports the printed value`, () => {
    const r = parseRevolutCryptoCsv(csv(usd(type, value)));
    expect(r.reconciled).toBe(true);
    expect(r.trades.map((t) => t.total)).toEqual([total]);
    expect(r.fields.rounded).toBe(1);
    expect(r.checks.find((c) => c.tolerance)).toMatchObject({ expected: 0, actual: 1, tolerance: { rappen: 1 } });
  });
}

test("two cents off a Revolut X row, or one cent off any other row, goes to review", () => {
  expect(parseRevolutCryptoCsv(csv(usd("Buy - Revolut X", "29.98"))).reconciled).toBe(false);
  for (const type of ["Buy", "Sell"]) expect(parseRevolutCryptoCsv(csv(chf(type, "29.99"))).reconciled).toBe(false);
});
