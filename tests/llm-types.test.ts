import { test, expect } from "vitest";
import { AnthropicBedrockMantle } from "@anthropic-ai/bedrock-sdk";

// Compile-time proof (npm run typecheck) that the Bedrock client has every method this app calls.
type Has = { beta: { messages: { create: unknown; toolRunner: unknown } }; messages: { parse: unknown } };
const check = (c: AnthropicBedrockMantle): Has => c;

test("the Bedrock Mantle client exposes create, toolRunner and parse", () => {
  const c = new AnthropicBedrockMantle({ awsRegion: "us-east-1", skipAuth: true });
  const h = check(c);
  expect(typeof h.beta.messages.create).toBe("function");
  expect(typeof h.beta.messages.toolRunner).toBe("function");
  expect(typeof h.messages.parse).toBe("function");
});
