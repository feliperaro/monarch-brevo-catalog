import { test, expect } from "vitest";
import { isVerifiedBy } from "../../server/agent/verify";

test("isVerifiedBy finds distinctive string params in the read body", () => {
  expect(isVerifiedBy({ email: "eduardo@example.com", listIds: [2] }, { contacts: [{ email: "eduardo@example.com" }] })).toBe(true);
  expect(isVerifiedBy({ attributes: { FNAME: "Eduardo" } }, { attributes: { FNAME: "eduardo" } })).toBe(true); // case-insensitive
  expect(isVerifiedBy({ name: "VIP" }, { items: [] })).toBe(false);
  expect(isVerifiedBy({ a: "ok" }, { x: "ok" })).toBe(false); // < 4 chars ignored
  expect(isVerifiedBy({ name: "<name>" }, { x: "<name>" })).toBe(false); // placeholders ignored
  expect(isVerifiedBy({}, { x: "anything" })).toBe(false);
});
