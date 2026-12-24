import { describe, expect, test } from "bun:test";
import { monthHref, partialLabel, resolveMonth, todayZurich } from "../lib/period";

const today = "2026-12-17";

describe("period", () => {
  test("defaults to the last complete month, also across a year", () => {
    expect(resolveMonth(undefined, today)).toBe("2026-11");
    expect(resolveMonth(undefined, "2027-01-01")).toBe("2026-12");
  });
  test("takes a past or the current month from the URL, nothing else", () => {
    expect(resolveMonth("2026-12", today)).toBe("2026-12");
    expect(resolveMonth("2024-02", today)).toBe("2024-02");
    for (const bad of ["2027-01", "2026-13", "2026-1", "x", ["2026-10"]]) expect(resolveMonth(bad, today)).toBe("2026-11");
  });
  test("keeps other parameters and leaves the default out of the URL", () => {
    expect(monthHref("/transactions", "q=roma", "2026-10", today)).toBe("/transactions?q=roma&m=2026-10");
    expect(monthHref("/insights", "m=2026-10", "2026-11", today)).toBe("/insights");
  });
  test("labels only the current month as partial", () => {
    expect(partialLabel("2026-12", today)).toBe("so far, day 17 of 31");
    expect(partialLabel("2028-02", "2028-02-29")).toBe("so far, day 29 of 29");
    expect(partialLabel("2026-11", today)).toBeUndefined();
  });
  test("today is the Swiss date, not the UTC one", () => {
    expect(todayZurich(new Date("2026-11-30T23:30:00Z"))).toBe("2026-12-01");
  });
});
