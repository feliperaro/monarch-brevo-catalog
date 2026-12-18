import { test, expect } from "vitest";
import { shapeOf, keepTestValues } from "../../server/catalog/shape";

test("shapeOf keeps keys and types only", () => {
  expect(shapeOf({ id: 7, name: "Felipe Co", tags: ["vip", "x"], ok: true, n: null, price: 1.5 }))
    .toEqual({ id: "<integer>", name: "<string>", tags: ["<string>"], ok: "<boolean>", n: null, price: "<number>" });
  expect(shapeOf([])).toEqual([]);
  expect(shapeOf("plain")).toBe("<string>");
});

test("keepTestValues keeps only test data", () => {
  expect(keepTestValues({ name: "mc-test-list-1", owner: "Felipe", email: "eduardo@example.com", other: "a@acme.io", listIds: [2] }))
    .toEqual({ name: "mc-test-list-1", owner: "<string>", email: "eduardo@example.com", other: "<string>", listIds: [2] });
});
