import { test, expect, vi } from "vitest";
import { waitForApproval, APPROVAL_TIMEOUT_MS } from "../../server/agent/approvals";

test("an approval waits 15 minutes, then declines and says it expired", async () => {
  vi.useFakeTimers();
  const pending = new Map<string, (ok: boolean) => void>();
  const expired: string[] = [];
  const p = waitForApproval(pending, "tool_1", (id) => expired.push(id));
  expect(APPROVAL_TIMEOUT_MS).toBe(15 * 60_000);
  vi.advanceTimersByTime(APPROVAL_TIMEOUT_MS - 1);
  expect(pending.has("tool_1")).toBe(true);
  vi.advanceTimersByTime(1);
  await expect(p).resolves.toBe(false);
  expect(expired).toEqual(["tool_1"]);
  expect(pending.has("tool_1")).toBe(false);
  vi.useRealTimers();
});

test("an answer in time resolves it and nothing expires later", async () => {
  vi.useFakeTimers();
  const pending = new Map<string, (ok: boolean) => void>();
  const expired: string[] = [];
  const p = waitForApproval(pending, "tool_2", (id) => expired.push(id));
  pending.get("tool_2")!(true);
  await expect(p).resolves.toBe(true);
  vi.advanceTimersByTime(APPROVAL_TIMEOUT_MS);
  expect(expired).toEqual([]);
  vi.useRealTimers();
});
