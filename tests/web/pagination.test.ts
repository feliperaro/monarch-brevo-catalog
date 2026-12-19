import { test, expect } from "vitest";
import { paginate } from "../../web/src/pagination";

const items = Array.from({ length: 366 }, (_, i) => i);

test("a middle page shows its slice and 1-based range", () => {
  const p = paginate(items, 2, 25);
  expect(p.rows).toEqual(items.slice(25, 50));
  expect(p).toMatchObject({ page: 2, pages: 15, from: 26, to: 50, total: 366 });
});

test("the last page is short", () => {
  expect(paginate(items, 15, 25)).toMatchObject({ page: 15, from: 351, to: 366 });
  expect(paginate(items, 15, 25).rows).toHaveLength(16);
});

test("a page past the end (filters shrank the list) clamps to the last page", () => {
  expect(paginate(items.slice(0, 30), 9, 25)).toMatchObject({ page: 2, pages: 2, from: 26, to: 30 });
});

test("page below 1 clamps to the first page", () => {
  expect(paginate(items, 0, 25).page).toBe(1);
});

test("an empty list is one empty page", () => {
  expect(paginate([], 3, 25)).toEqual({ rows: [], page: 1, pages: 1, from: 0, to: 0, total: 0 });
});
