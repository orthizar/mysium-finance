import { expect, test } from "bun:test";
import type { FileRow } from "../components/doc-meta";
import { fileSize, filterFiles, groupOf, nextSort, sortFiles, toCsv, words } from "../lib/documents-table";

const row = (o: Partial<FileRow>): FileRow => ({ id: o.name ?? "x", name: "x", kind: "rep", status: "ok", job: null, summary: null, error: null, ...o });
const files = [
  row({ name: "b.pdf", summary: { periodEnd: "2026-10-31", count: 3 } }),
  row({ name: "a.jpg", kind: "receipt", status: "review" }),
  row({ name: "c.pdf", kind: "kk", state: "archived", status: "review", summary: { periodEnd: "2026-11-30", count: 9 } }),
];

test("every word must match, filters narrow by status and group", () => {
  expect(filterFiles(files, { words: words("card KEPT") }).map((f) => f.name)).toEqual(["c.pdf"]);
  expect(filterFiles(files, { words: words("card receipt") })).toEqual([]);
  expect(filterFiles(files, { words: [], status: "attention" }).map((f) => f.name)).toEqual(["a.jpg"]);
  expect(filterFiles(files, { words: [], group: "Bank" }).map((f) => f.name)).toEqual(["b.pdf", "c.pdf"]);
  expect(groupOf("ech0196")).toBe("Tax");
  expect(groupOf("unknown")).toBe("Other");
});

test("sorting: first direction, toggle, second key", () => {
  const byPeriod = nextSort([], "period", false);
  expect(sortFiles(files, byPeriod).map((f) => f.name)).toEqual(["c.pdf", "b.pdf", "a.jpg"]);
  expect(nextSort(byPeriod, "period", false)).toEqual([{ key: "period", dir: 1 }]);
  expect(nextSort(byPeriod, "name", true)).toEqual([{ key: "period", dir: -1 }, { key: "name", dir: 1 }]);
  expect(sortFiles(files, [{ key: "kind", dir: 1 }, { key: "name", dir: -1 }]).map((f) => f.name)).toEqual(["b.pdf", "c.pdf", "a.jpg"]);
});

test("the CSV quotes and never starts a cell with a formula", () => {
  const csv = toCsv([row({ name: '=1+"2".pdf' })]);
  expect(csv.split("\r\n")[1]!.startsWith(`"'=1+""2"".pdf",`)).toBe(true);
  expect(fileSize("2500000")).toBe("2.5 MB");
  expect(fileSize(10)).toBe("1 KB");
});
