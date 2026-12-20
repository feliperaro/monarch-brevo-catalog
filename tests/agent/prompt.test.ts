import { test, expect } from "vitest";
import { systemPrompt } from "../../server/agent/prompt";

test("the agent looks up field names the account defines instead of guessing them", () => {
  const p = systemPrompt("brevo", { public: 1, private: 1, both: 0 });
  expect(p).toContain("Never invent field names either");
  expect(p).toMatch(/list them with a read action first and use the exact names it returns/);
});

test("verifying a write checks every value it set, and says which came back empty", () => {
  const p = systemPrompt("brevo", { public: 1, private: 1, both: 0 });
  expect(p).toContain("check every value you set, not only that the object exists");
});
