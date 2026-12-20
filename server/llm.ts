import Anthropic from "@anthropic-ai/sdk";
import { AnthropicBedrockMantle } from "@anthropic-ai/bedrock-sdk";

/** The slice of the Anthropic client this app uses: lets tests pass a scripted fake. */
export type LlmClient = {
  beta: { messages: {
    create: (params: any) => Promise<Anthropic.Beta.Messages.BetaMessage>;
    /** The SDK's tool runner (agent loop over runnable tools), used by the explorer. */
    toolRunner?: (params: any) => AsyncIterable<Anthropic.Beta.Messages.BetaMessage> & { pushMessages: (...m: any[]) => void };
  } };
  messages: { parse: (params: any) => Promise<{ parsed_output: unknown; stop_reason: string | null }> };
};

export type Provider = "anthropic" | "bedrock";

/** CLAUDE_PROVIDER=bedrock runs the model in Amazon Bedrock (AWS credentials and billing); anything else is the Anthropic API. */
export function provider(env: NodeJS.ProcessEnv = process.env): Provider {
  return env.CLAUDE_PROVIDER?.trim().toLowerCase() === "bedrock" ? "bedrock" : "anthropic";
}

/** The model id for the active provider: Bedrock ids carry the "anthropic." prefix. */
export function modelId(env: NodeJS.ProcessEnv = process.env): string {
  const m = env.MODEL || "claude-opus-5-5";
  return provider(env) === "bedrock" && !m.startsWith("anthropic.") ? `anthropic.${m}` : m;
}

/**
 * Anthropic API: Anthropic SDK credentials (ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile).
 * Bedrock: the AWS credential chain (env vars, profile, or the EC2 instance role) in AWS_REGION.
 */
export function createClient(env: NodeJS.ProcessEnv = process.env): LlmClient {
  if (provider(env) === "bedrock") return new AnthropicBedrockMantle({ awsRegion: env.AWS_REGION }) as unknown as LlmClient;
  return new Anthropic() as unknown as LlmClient;
}

export const model = (): string => modelId();

/** Server-side refusal fallbacks on the Anthropic API. Bedrock has no server-side fallbacks: a refusal ends that request. */
export function fallbackParams(env: NodeJS.ProcessEnv = process.env): { betas?: string[]; fallbacks?: "default" } {
  if (provider(env) === "bedrock") return {};
  return { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
}
