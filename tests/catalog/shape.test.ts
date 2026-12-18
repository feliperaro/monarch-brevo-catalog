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

test("keys that hold user data (emails, names) are shaped too (I9)", () => {
  expect(shapeOf({ "maria.silva@gmail.com": { a: 1 }, ok: 2 })).toEqual({ "<key>": { a: "<integer>" }, ok: "<integer>" });
  expect(keepTestValues({ "Maria Silva": "x", "mc-test-a@example.com": 1 })).toEqual({ "<key>": "<string>", "mc-test-a@example.com": 1 });
});

test("long numbers (phones) are not kept as test values (I9)", () => {
  expect(keepTestValues({ phone: 5511987654321, id: 42 })).toEqual({ phone: "<integer>", id: 42 });
});

test("committedUrl keeps only test values and small numbers in the query (I9)", async () => {
  const { committedUrl } = await import("../../server/catalog/shape");
  const u = new URL(committedUrl("https://app.brevo.com/a?q=Maria+Silva&limit=50&email=mc-test-a%40example.com"));
  expect(Object.fromEntries(u.searchParams)).toEqual({ q: "<string>", limit: "50", email: "mc-test-a@example.com" });
  expect(committedUrl("not a url")).toBe("<url>");
});

test("committedVerdict keeps only the agent's RESULT verdict, redacted (PR #3 review, TS twin)", async () => {
  const { committedVerdict } = await import("../../server/catalog/shape");
  expect(committedVerdict("Found maria.silva@gmail.com.\nRESULT: ok - found maria.silva@gmail.com (Maria Silva)", [])).toBe("RESULT: ok");
  expect(committedVerdict("RESULT: failed - VALIDATION for maria.silva@gmail.com", [])).toMatch(/^RESULT: failed - VALIDATION for user-\d+@example\.com$/);
  expect(committedVerdict("I listed Maria Silva's lists.", [])).toBe("");
  expect(committedVerdict("error: 401 for key xkeysib-SECRETVALUE123", ["xkeysib-SECRETVALUE123"])).not.toContain("SECRETVALUE");
});
