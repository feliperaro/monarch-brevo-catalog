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
  expect(modelErrorText(apiError(401, "invalid x-api-key", "authentication_error"))).toBe("The model's API key was refused: check ANTHROPIC_API_KEY in .env, then restart the server.");
  expect(modelErrorText(apiError(429, "rate limited", "rate_limit_error"))).toBe("The model is rate-limited right now: wait a minute, then try again.");
  expect(modelErrorText(apiError(529, "Overloaded", "overloaded_error"))).toBe("The model is overloaded right now: try again in a minute.");
});

test("any other error keeps its own message", () => {
  expect(modelErrorText(new Error("socket hang up"))).toBe("socket hang up");
  expect(modelErrorText(apiError(400, "messages: field required"))).toBe("400 messages: field required");
});
