import Anthropic from "@anthropic-ai/sdk";
import { MODEL } from "./config";

/** The slice of the Anthropic client this app uses: lets tests pass a scripted fake. */
export type LlmClient = {
  beta: { messages: { create: (params: any) => Promise<Anthropic.Beta.Messages.BetaMessage> } };
  messages: { parse: (params: any) => Promise<{ parsed_output: unknown; stop_reason: string | null }> };
};

/** Credentials resolve from ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile. */
export function createClient(): LlmClient {
  return new Anthropic() as unknown as LlmClient;
}

export const model = MODEL;
