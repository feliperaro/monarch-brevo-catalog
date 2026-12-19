import { test, expect } from "vitest";
import { tabsFor } from "../../web/src/nav";

test("agents get chat and dashboard", () => {
  expect(tabsFor("agent")).toEqual(["chat", "dashboard"]);
});
test("admins also get connect, catalog and users", () => {
  expect(tabsFor("admin")).toEqual(["chat", "dashboard", "admin:connect", "admin:catalog", "admin:users"]);
});
