import { test, expect } from "vitest";
import { sessionState } from "../../web/src/sessionState";

test("a saved session the app rejects is shown as expired, never green", () => {
  expect(sessionState({ connected: true, alive: false })).toMatchObject({ kind: "expired", pill: "pill warn" });
});
test("green only when the app accepted the session", () => {
  expect(sessionState({ connected: true, alive: true })).toMatchObject({ kind: "alive", pill: "pill ok" });
});
test("saved but not testable is 'saved', not green", () => {
  expect(sessionState({ connected: true, alive: null })).toMatchObject({ kind: "saved", pill: "pill" });
  expect(sessionState({ connected: true })).toMatchObject({ kind: "saved" });
});
test("no session saved", () => {
  expect(sessionState({ connected: false })).toMatchObject({ kind: "none", pill: "pill" });
  expect(sessionState(undefined)).toMatchObject({ kind: "none" });
});
