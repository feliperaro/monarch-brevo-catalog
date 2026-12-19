import { test, expect } from "vitest";
import { STEPS } from "../../web/src/nav";

test("the nav is the brief's three parts, in order", () => {
  expect(STEPS.map((s) => s.id)).toEqual(["connect", "discover", "run"]);
  expect(STEPS.map((s) => s.label)).toEqual(["1 Connect", "2 Explore catalog", "3 Ask the agent"]);
});
