import { z } from "zod";
import type Anthropic from "@anthropic-ai/sdk";
import type { StorageState } from "../connect/session";
import type { RawExchange } from "../discovery/normalize";
import { fallbackParams, model, type LlmClient } from "../llm";
import { ExplorerBrowser, type Snapshot } from "./browser";
import { leftovers, newGuardState } from "./guard";
import { EXPLORER_PROMPT } from "./prompt";

export type ExploreBudget = { maxSteps: number; maxTokens: number };
export const DEFAULT_BUDGET: ExploreBudget = { maxSteps: 120, maxTokens: 1_500_000 };
export type ExploreResult = {
  exchanges: RawExchange[]; storageState: StorageState; leftovers: string[]; steps: number;
  /** input counts uncached, cache-write and cache-read input tokens: all of it is history the model was sent. */
  usage: { input: number; output: number };
  stopped: "finished" | "steps" | "tokens" | "cancelled" | "session_expired" | "refused";
};

/** Shared state between the tools and the loop. */
export type ToolState = { steps: number; finished?: string; expired?: boolean; wrapUp?: boolean };
type Browserish = Pick<ExplorerBrowser, "snapshot" | "screenshot" | "click" | "fill" | "goto" | "sessionExpired">;

/** Extra steps after the budget is reached, so the explorer can delete what it created. */
const CLEANUP_STEPS = 30;
/** Hard stop above the token budget, cleanup included. */
const TOKEN_HARD_FACTOR = 1.3;

export function formatSnapshot(s: Snapshot): string {
  const els = s.elements.map((e) => `${e.n}. ${e.role} "${e.name}"${e.type ? ` (${e.type})` : ""}${e.placeholder ? ` placeholder="${e.placeholder}"` : ""}${e.href ? ` → ${e.href}` : ""}`);
  return `url: ${s.url}\ntitle: ${s.title}\ntabs: ${s.tabs}\nelements:\n${els.join("\n")}\n\npage text:\n${s.text}`;
}

type ToolResultContent = string | Array<Anthropic.Beta.Messages.BetaTextBlockParam | Anthropic.Beta.Messages.BetaImageBlockParam>;
/** One explorer tool: its definition for the model, the zod schema its input is checked against, and our code that runs it. */
export type ExplorerTool<S extends z.ZodType = z.ZodType> = {
  name: string; description: string; schema: S; run: (input: z.infer<S>) => Promise<ToolResultContent>;
};
const tool = <S extends z.ZodType>(t: ExplorerTool<S>): ExplorerTool => t as unknown as ExplorerTool;

/** The definition the model sees: name, description and the JSON schema of the input (no $schema key). */
export function toolDefinition(t: ExplorerTool): Anthropic.Beta.Messages.BetaTool {
  const { $schema: _drop, ...input_schema } = z.toJSONSchema(t.schema) as Record<string, unknown>;
  return { name: t.name, description: t.description, input_schema: input_schema as Anthropic.Beta.Messages.BetaTool.InputSchema };
}

export function explorerTools(b: Browserish, st: ToolState, onStep: (msg: string) => void): ExplorerTool[] {
  /** Every call is one step; the session check and the budget note ride on every answer. */
  const BUDGET_NOTE = "BUDGET REACHED: stop exploring. Delete every mc-test- object you created, then call finish.";
  /** image: the answer is image data, so it is neither logged nor given the budget note (that goes beside it as text). */
  const step = async <T>(label: string, f: () => Promise<T>, image = false): Promise<T | string> => {
    st.steps++;
    const out = await f();
    if (b.sessionExpired()) {
      st.expired = true;
      onStep(`${label} → session expired`);
      return "SESSION_EXPIRED: the app shows its login page; the session ended. Stop now and call finish.";
    }
    onStep(typeof out === "string" && !image ? `${label} → ${out.split("\n")[0].slice(0, 200)}` : label);
    // What the guard stopped is part of the run's record: show it to the person, not only to the model.
    if (typeof out === "string" && !image) for (const l of out.split("\n").slice(1)) if (/^(blocked|refused):/.test(l)) onStep(l.slice(0, 300));
    if (st.wrapUp && typeof out === "string" && !image) return `${out}\n${BUDGET_NOTE}`;
    return out;
  };
  return [
    tool({
      name: "snapshot", description: "The current page: URL, numbered interactive elements and visible text.",
      schema: z.object({}),
      run: async () => step("snapshot", async () => formatSnapshot(await b.snapshot())) as Promise<string>,
    }),
    tool({
      name: "screenshot", description: "A screenshot of the current page, when the snapshot is not enough.",
      schema: z.object({}),
      run: async () => {
        const out = await step("screenshot", async () => (await b.screenshot()).toString("base64"), true);
        if (st.expired) return out as string;
        const image = { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: out as string } };
        return st.wrapUp ? [image, { type: "text" as const, text: BUDGET_NOTE }] : [image];
      },
    }),
    tool({
      name: "click", description: "Click element n from the latest snapshot.",
      schema: z.object({ n: z.number().int().describe("element number from the latest snapshot") }),
      run: async ({ n }) => step(`click ${n}`, () => b.click(n)) as Promise<string>,
    }),
    tool({
      name: "fill", description: "Type text into element n from the latest snapshot (replaces its value). Form values must start with mc-test-.",
      schema: z.object({ n: z.number().int(), text: z.string() }),
      run: async ({ n, text }) => step(`fill ${n}`, () => b.fill(n, text)) as Promise<string>,
    }),
    tool({
      name: "goto", description: "Open a URL of this app (absolute, or relative to the current page).",
      schema: z.object({ url: z.string() }),
      run: async ({ url }) => step(`goto ${url}`, () => b.goto(url)) as Promise<string>,
    }),
    tool({
      name: "finish", description: "End the exploration, after deleting every mc-test- object you created.",
      schema: z.object({ summary: z.string().describe("areas covered and actions triggered") }),
      run: async ({ summary }) => { st.finished = summary; onStep(`finish: ${summary.slice(0, 200)}`); return "Exploration finished."; },
    }),
  ];
}

type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type ToolUse = Anthropic.Beta.Messages.BetaToolUseBlock;
type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

/** Run one tool call from the model. Bad input, an unknown tool or a tool that throws become an error result the model can read. */
async function runToolUse(tools: Map<string, ExplorerTool>, u: ToolUse): Promise<ToolResult> {
  const err = (text: string): ToolResult => ({ type: "tool_result", tool_use_id: u.id, content: text, is_error: true });
  const t = tools.get(u.name);
  if (!t) return err(`Error: unknown tool ${u.name}. Use one of: ${[...tools.keys()].join(", ")}.`);
  const input = t.schema.safeParse(u.input ?? {});
  if (!input.success) return err(`Error: invalid input for ${u.name}: ${input.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}`);
  try {
    return { type: "tool_result", tool_use_id: u.id, content: await t.run(input.data) };
  } catch (e) {
    return err(`Error: ${(e as Error).message}`);
  }
}

/**
 * The explorer agent: our loop. Each turn sends the history and the six tool definitions to the model, runs the tool calls
 * it asks for through the guarded browser, and sends the answers back, until the model stops calling tools, calls finish,
 * the session ends, the run is cancelled, or the budget (plus cleanup steps) runs out.
 */
export async function runExplorer(
  opts: { appOrigin: string; storageState: StorageState; productDomain: string; testEmail?: string; loginHosts: string[]; headless: boolean; budget: ExploreBudget; signal: AbortSignal },
  deps: { client: LlmClient; launch?: typeof ExplorerBrowser.launch; onStep: (msg: string, steps: number, tokens: number) => void },
): Promise<ExploreResult> {
  const guard = newGuardState(opts.productDomain, opts.testEmail);
  const exchanges: RawExchange[] = [];
  const b = await (deps.launch ?? ExplorerBrowser.launch)({
    startUrl: opts.appOrigin + "/", storageState: opts.storageState, headless: opts.headless, guard, loginHosts: opts.loginHosts,
    onExchange: (e) => exchanges.push(e),
  });
  const st: ToolState = { steps: 0 };
  const usage = { input: 0, output: 0 };
  let budgetHit: "steps" | "tokens" | undefined;
  let stopped: ExploreResult["stopped"] = "finished";
  const tokens = () => usage.input + usage.output;
  const checkBudget = () => {
    if (!budgetHit && st.steps >= opts.budget.maxSteps) budgetHit = "steps";
    if (!budgetHit && tokens() >= opts.budget.maxTokens) budgetHit = "tokens";
    if (budgetHit) st.wrapUp = true;
  };
  const tools = explorerTools(b, st, (m) => deps.onStep(m, st.steps, tokens()));
  const byName = new Map(tools.map((t) => [t.name, t]));
  const definitions = tools.map(toolDefinition);
  const goal = [
    `Explore the signed-in app at ${opts.appOrigin}.`,
    opts.testEmail ? `TEST_EMAIL is ${opts.testEmail}: you may send ONE test email of a campaign to it, and to nobody else.` : "TEST_EMAIL is not set: never send anything.",
    `Budget: about ${opts.budget.maxSteps} tool calls.`,
  ].join("\n");
  const messages: MessageParam[] = [{ role: "user", content: goal }];
  let storageState = opts.storageState;
  try {
    for (let turn = 0; turn < opts.budget.maxSteps + CLEANUP_STEPS; turn++) {
      if (opts.signal.aborted) { stopped = "cancelled"; break; }
      const res = await deps.client.beta.messages.create({
        model: model(), max_tokens: 16000, system: EXPLORER_PROMPT, tools: definitions, messages,
        output_config: { effort: "medium" }, cache_control: { type: "ephemeral" },
        ...fallbackParams(),
      });
      usage.input += (res.usage?.input_tokens ?? 0) + (res.usage?.cache_creation_input_tokens ?? 0) + (res.usage?.cache_read_input_tokens ?? 0);
      usage.output += res.usage?.output_tokens ?? 0;
      checkBudget();
      if (res.stop_reason === "refusal") { stopped = "refused"; break; }
      // Cancelled while the model was answering: run none of that reply's clicks and fills.
      if (opts.signal.aborted) { stopped = "cancelled"; break; }
      messages.push({ role: "assistant", content: res.content as any });
      if (res.stop_reason === "pause_turn") continue;
      const uses = res.content.filter((x): x is ToolUse => x.type === "tool_use");
      if (res.stop_reason === "max_tokens") { deps.onStep("The model's reply hit the token limit; exploration ended.", st.steps, tokens()); break; }
      // No tool call: the model is done.
      if (res.stop_reason !== "tool_use" || uses.length === 0) break;
      const results: ToolResult[] = [];
      for (const u of uses) {
        // A cancel between two calls of one reply: the rest are answered, not run, so the history stays valid.
        if (opts.signal.aborted) { stopped = "cancelled"; results.push({ type: "tool_result", tool_use_id: u.id, content: "Not run: the exploration was cancelled.", is_error: true }); continue; }
        results.push(await runToolUse(byName, u));
      }
      messages.push({ role: "user", content: results });
      checkBudget();
      if (st.expired) { stopped = "session_expired"; break; }
      if (st.finished !== undefined) break;
      if (stopped === "cancelled" || opts.signal.aborted) { stopped = "cancelled"; break; }
      if (tokens() >= opts.budget.maxTokens * TOKEN_HARD_FACTOR) break;
    }
    if (stopped === "finished" && budgetHit) stopped = budgetHit;
  } finally {
    storageState = await (b as ExplorerBrowser).close?.() ?? storageState;
  }
  return { exchanges, storageState, leftovers: leftovers(guard), steps: st.steps, usage, stopped };
}
