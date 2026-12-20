import { test, expect } from "vitest";
import { modelErrorText } from "../../server/agent/modelError";

/** The shape the Anthropic SDK throws: a status, and a message that starts with it. */
const apiError = (status: number, message: string, type = "invalid_request_error") =>
  Object.assign(new Error(`${status} ${message}`), { status, error: { type: "error", error: { type, message } } });

test("no credit says what to do, without the raw API text", () => {
  const t = modelErrorText(apiError(400, "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."));
  expect(t).toBe("The model's account is out of credit. Add credit to the Anthropic account whose key is in .env (Plans & Billing), then try again.");
  expect(t).not.toMatch(/request_id|invalid_request_error|^400/);
});

test("a refused key, a rate limit and an overload each say what to do", () => {
  expect(modelErrorText(apiError(401, "invalid x-api-key", "authentication_error"))).toBe("The model's API key was refused: check ANTHROPIC_API_KEY in .env, then restart the server. The API said: invalid x-api-key");
  expect(modelErrorText(apiError(429, "rate limited", "rate_limit_error"))).toBe("The model is rate-limited right now: wait a minute, then try again. The API said: rate limited");
  expect(modelErrorText(apiError(529, "Overloaded", "overloaded_error"))).toBe("The model is overloaded right now: try again in a minute.");
});

test("any other error keeps its own message", () => {
  expect(modelErrorText(new Error("socket hang up"))).toBe("socket hang up");
  expect(modelErrorText(apiError(400, "messages: field required"))).toBe("400 messages: field required");
});

test("a rate limit keeps the API's text, which names the limit that was hit", () => {
  const t = modelErrorText(apiError(429, "This request would exceed the rate limit for your organization of 30,000 input tokens per minute.", "rate_limit_error"));
  expect(t).toMatch(/^The model is rate-limited right now/);
  expect(t).toContain("30,000 input tokens per minute");
  expect(t).not.toMatch(/rate_limit_error|^429/);
});

test("a refused key or rate limit with no API text still gives the plain step", () => {
  expect(modelErrorText(Object.assign(new Error("429"), { status: 429 }))).toBe("The model is rate-limited right now: wait a minute, then try again.");
});
