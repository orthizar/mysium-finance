import { describe, expect, test } from "bun:test";
import { apiQuery, nextSort, parseView, rappen, selectionKey, viewSearch } from "../lib/bookings";

describe("bookings view", () => {
  test("reads CHF as integer Rappen", () => {
    expect([rappen("64.2"), rappen("1'250,05"), rappen("0.1"), rappen("7"), rappen("-3"), rappen("abc"), rappen("")]).toEqual(["6420", "125005", "10", "700", undefined, undefined, undefined]);
  });
  test("survives the URL and keeps the month", () => {
    const search = "m=2026-10&scope=all&q=roma&category=food&category=housing.rent&min=10&sort=amount%3Aasc&page=2&size=50";
    const view = parseView(new URLSearchParams(search));
    expect(viewSearch("m=2026-10", view)).toBe(search);
    expect(viewSearch("m=2026-10", parseView(new URLSearchParams()))).toBe("m=2026-10");
    expect(parseView(new URLSearchParams("sort=nope:asc&size=7&page=-1&dir=x"))).toMatchObject({ sort: [["date", "desc"]], size: 25, page: 1, dir: "" });
  });
  test("asks the backend in Rappen, for the month unless all time", () => {
    const view = parseView(new URLSearchParams("min=10.50&max=x"));
    expect(apiQuery(view, "2026-11")).toBe("month=2026-11&min=1050");
    expect(apiQuery({ ...view, all: true, min: "" }, "2026-11")).toBe("");
  });
  test("a selection lasts only while the same rows match", () => {
    const view = parseView(new URLSearchParams());
    const key = (change: Partial<typeof view>, month = "2026-11") => selectionKey({ ...view, ...change }, month);
    for (const change of [{ q: "roma" }, { dir: "in" as const }, { cats: ["food"] }, { accts: ["a"] }, { min: "1" }, { max: "2" }, { all: true }]) expect(key(change)).not.toBe(key({}));
    expect(key({}, "2026-10")).not.toBe(key({}));
    // Sorting and paging show the same rows in another order.
    expect(key({ page: 2, size: 50, sort: [["amount", "asc"]] })).toBe(key({}));
  });
  test("sorts by one key, or with shift by several", () => {
    expect(nextSort([["date", "desc"]], "date", false)).toEqual([["date", "asc"]]);
    expect(nextSort([["date", "desc"]], "name", false)).toEqual([["name", "asc"]]);
    expect(nextSort([["date", "desc"]], "amount", true)).toEqual([["date", "desc"], ["amount", "desc"]]);
    expect(nextSort([["date", "desc"], ["amount", "desc"]], "date", true)).toEqual([["date", "asc"], ["amount", "desc"]]);
  });
});
