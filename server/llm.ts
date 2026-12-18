import Anthropic from "@anthropic-ai/sdk";
import { MODEL } from "./config";

/** The slice of the Anthropic client this app uses: lets tests pass a scripted fake. */
export type LlmClient = {
  beta: { messages: {
    create: (params: any) => Promise<Anthropic.Beta.Messages.BetaMessage>;
    /** The SDK's tool runner (agent loop over runnable tools), used by the explorer. */
    toolRunner?: (params: any) => AsyncIterable<Anthropic.Beta.Messages.BetaMessage> & { pushMessages: (...m: any[]) => void };
  } };
  messages: { parse: (params: any) => Promise<{ parsed_output: unknown; stop_reason: string | null }> };
};

/** Credentials resolve from ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile. */
export function createClient(): LlmClient {
  return new Anthropic() as unknown as LlmClient;
}

export const model = MODEL;

/** Server-side refusal fallbacks, sent on every Claude request of this app. */
export function fallbackParams(_env: NodeJS.ProcessEnv = process.env): { betas?: string[]; fallbacks?: "default" } {
  return { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
}
