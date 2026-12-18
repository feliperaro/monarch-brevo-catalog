import { test, expect } from "vitest";
import { fallbackParams, modelId, provider } from "../server/llm";

test("provider is anthropic unless CLAUDE_PROVIDER=bedrock", () => {
  expect(provider({})).toBe("anthropic");
  expect(provider({ CLAUDE_PROVIDER: "bedrock" })).toBe("bedrock");
});

test("server-side fallbacks only on the first-party API", () => {
  expect(fallbackParams({ CLAUDE_PROVIDER: "bedrock" })).toEqual({});
  expect(fallbackParams({})).toEqual({ betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
});

test("model id gets the anthropic. prefix on Bedrock, once", () => {
  expect(modelId({})).toBe("claude-opus-5-5");
  expect(modelId({ CLAUDE_PROVIDER: "bedrock" })).toBe("anthropic.claude-opus-5-5");
  expect(modelId({ CLAUDE_PROVIDER: "bedrock", MODEL: "anthropic.claude-opus-5-5" })).toBe("anthropic.claude-opus-5-5");
});
