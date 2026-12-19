import { test, expect } from "vitest";
import { activityRow, catalogTotal } from "../../web/src/dashboard";

const base = { at: "2026-12-18T10:20:30.123Z", userId: "u1", username: "ana", chatId: "c", actionId: "a", actionName: "List contacts", ok: true, verified: true };

test("formats a verified row", () => {
  expect(activityRow({ ...base, binding: "private", runId: "r1" })).toEqual({ time: "2026-12-18 10:20:30", user: "ana", action: "List contacts", binding: "private", outcome: "✓ verified", runId: "r1" });
});
test("failed and unverified outcomes", () => {
  expect(activityRow({ ...base, ok: false, verified: false }).outcome).toBe("✗ failed");
  expect(activityRow({ ...base, verified: false }).outcome).toBe("ok");
  expect(activityRow(base).binding).toBe("-");
});
test("blocked is kept apart from failed", () => {
  expect(activityRow({ ...base, ok: false, verified: false, blocked: true }).outcome).toBe("⛔ blocked");
});
test("catalogTotal", () => {
  expect(catalogTotal(null)).toBe(0);
  expect(catalogTotal({ public: 1, private: 2, both: 3 })).toBe(6);
});
