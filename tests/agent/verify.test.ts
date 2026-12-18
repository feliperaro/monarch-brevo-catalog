import { test, expect } from "vitest";
import { isVerifiedBy } from "../../server/agent/verify";

const w = (params: unknown) => ({ params, resource: "contacts" });
const r = (body: unknown) => ({ body, resource: "contacts" });

test("isVerifiedBy finds distinctive string params in the read body", () => {
  expect(isVerifiedBy(w({ email: "eduardo@example.com", listIds: [2] }), r({ contacts: [{ email: "eduardo@example.com" }] }))).toBe(true);
  expect(isVerifiedBy(w({ attributes: { FNAME: "Eduardo Silva" } }), r({ attributes: { FNAME: "eduardo silva" } }))).toBe(true); // case-insensitive
  expect(isVerifiedBy(w({ attributes: { FNAME: "Eduardo" } }), r({ attributes: { FNAME: "Eduardo" } }))).toBe(false); // a single short word is not evidence
  expect(isVerifiedBy(w({ name: "VIP" }), r({ items: [] }))).toBe(false);
  expect(isVerifiedBy(w({ name: "<name>" }), r({ x: "<name>" }))).toBe(false); // placeholders ignored
  expect(isVerifiedBy(w({}), r({ x: "anything" }))).toBe(false);
  // a search read that echoes its own query is not evidence
  expect(isVerifiedBy(w({ email: "eduardo@example.com" }), { ...r({ query: "eduardo@example.com", results: [] }), params: { q: "eduardo@example.com" } })).toBe(false);
});

test("evidence never repeats a value that is not test data (I9)", async () => {
  const { verificationEvidence } = await import("../../server/agent/verify");
  const w = { params: { email: "maria.silva@gmail.com" }, resource: "contacts", verb: "create", responseBody: { id: 9 } };
  expect(verificationEvidence(w, { body: { contacts: [{ id: 9, email: "maria.silva@gmail.com" }] }, resource: "contacts" })).toBe("id 9");
  expect(verificationEvidence({ ...w, responseBody: {} }, { body: { contacts: [{ email: "maria.silva@gmail.com" }] }, resource: "contacts" })).toBe("a value it sent");
  expect(verificationEvidence({ ...w, params: { email: "mc-test-a@example.com" } }, { body: [{ email: "mc-test-a@example.com" }], resource: "contacts" })).toBe("mc-test-a@example.com");
});
