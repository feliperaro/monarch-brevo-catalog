import { test, expect } from "vitest";
import { estimateCostUsd } from "../server/agent/cost";

test("estimateCostUsd uses the model's rates (Opus 5.5)", () => {
  expect(estimateCostUsd({ input: 1_000_000, output: 0, cacheRead: 0 })).toBe(4);
  expect(estimateCostUsd({ input: 0, output: 1_000_000, cacheRead: 0 })).toBe(20);
  expect(estimateCostUsd({ input: 100_000, output: 10_000, cacheRead: 500_000 })).toBeCloseTo(0.4 + 0.2 + 0.1);
});
