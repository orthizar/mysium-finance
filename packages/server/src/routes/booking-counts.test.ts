import { expect, test } from "bun:test";
import { bookingCounts } from "./booking-counts";

test("a booking split over categories counts once per group and once overall", () => {
  const rows = [
    { id: "a", category: "food.groceries" },
    { id: "a", category: "food.bakery" },
    { id: "a", category: "shopping.general" },
    { id: "b", category: "food.groceries" },
    { id: "c", category: "income.salary" },
    { id: "d", category: "transfer.own" },
  ];
  expect(bookingCounts(rows)).toEqual({ all: 3, expense: 2, income: 1, groups: { food: 2, shopping: 1 } });
});
