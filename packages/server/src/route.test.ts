import { expect, test } from "bun:test";
import { detectAll, route, type Candidate } from "./route";

const c = (parser: string, confidence: number): Candidate => ({ parser, confidence, reason: "test" });

test("a confident parser with a clear lead wins", () => {
  expect(route([c("postfinance.rep", 0.9), c("postfinance.kk", 0.4)]).kind).toBe("rep");
});

test("below the threshold nobody is picked, whatever the hint", () => {
  expect(route([c("postfinance.rep", 0.6)], "statement")).toEqual({ candidates: [c("postfinance.rep", 0.6)] });
  expect(route([])).toEqual({ candidates: [] });
});

test("within the margin it is ambiguous unless the hint settles it", () => {
  const two = [c("postfinance.rep", 0.9), c("ch.lohnausweis", 0.8)];
  expect(route(two).ambiguous).toEqual(["postfinance.rep", "ch.lohnausweis"]);
  expect(route(two, "salary").kind).toBe("lohnausweis");
  expect(route(two, "insurance").ambiguous).toHaveLength(2);
});

test("every registered parser is asked", () => {
  expect(detectAll({ name: "REP_1.pdf", mime: "application/pdf" })).toEqual([{ parser: "postfinance.rep", confidence: 0.6, reason: "file name" }]);
});
