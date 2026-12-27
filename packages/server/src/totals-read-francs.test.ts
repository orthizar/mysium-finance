// RFC 0012: a total over bookings reads `transactions_chf`. `sum(amount)` adds euros to francs, so
// the build fails on one, unless the line says it adds up one account's own currency.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

const DIR = new URL("./", import.meta.url).pathname;

test("no server code sums booking amounts across currencies", () => {
  const found = (readdirSync(DIR, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .flatMap((f) =>
      readFileSync(DIR + f, "utf8")
        .split("\n")
        // `sum(${x.amount}`, directly or as a `case` over a split (`net.amount` and `amountChf` are francs).
        .flatMap((line, n) => (/\bsum\((?:case when \$\{[\w.]+\} is null then )?\$\{(?!net\.)(?:\w+\.)?amount\}/.test(line) && !line.includes("own currency") ? [`${f}:${n + 1}: ${line.trim()}`] : [])),
    );
  expect(found).toEqual([]);
});
