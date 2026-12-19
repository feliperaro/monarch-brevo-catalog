import { z } from "zod";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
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

export function explorerTools(b: Browserish, st: ToolState, onStep: (msg: string) => void) {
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
    betaZodTool({
      name: "snapshot", description: "The current page: URL, numbered interactive elements and visible text.",
      inputSchema: z.object({}),
      run: async () => step("snapshot", async () => formatSnapshot(await b.snapshot())) as Promise<string>,
    }),
    betaZodTool({
      name: "screenshot", description: "A screenshot of the current page, when the snapshot is not enough.",
      inputSchema: z.object({}),
      run: async () => {
        const out = await step("screenshot", async () => (await b.screenshot()).toString("base64"), true);
        if (st.expired) return out as string;
        const image = { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: out as string } };
        return st.wrapUp ? [image, { type: "text" as const, text: BUDGET_NOTE }] : [image];
      },
    }),
    betaZodTool({
      name: "click", description: "Click element n from the latest snapshot.",
      inputSchema: z.object({ n: z.number().int().describe("element number from the latest snapshot") }),
      run: async ({ n }) => step(`click ${n}`, () => b.click(n)) as Promise<string>,
    }),
    betaZodTool({
      name: "fill", description: "Type text into element n from the latest snapshot (replaces its value). Form values must start with mc-test-.",
      inputSchema: z.object({ n: z.number().int(), text: z.string() }),
      run: async ({ n, text }) => step(`fill ${n}`, () => b.fill(n, text)) as Promise<string>,
    }),
    betaZodTool({
      name: "goto", description: "Open a URL of this app (absolute, or relative to the current page).",
      inputSchema: z.object({ url: z.string() }),
      run: async ({ url }) => step(`goto ${url}`, () => b.goto(url)) as Promise<string>,
    }),
    betaZodTool({
      name: "finish", description: "End the exploration, after deleting every mc-test- object you created.",
      inputSchema: z.object({ summary: z.string().describe("areas covered and actions triggered") }),
      run: async ({ summary }) => { st.finished = summary; onStep(`finish: ${summary.slice(0, 200)}`); return "Exploration finished. Reply with one short line and no more tool calls."; },
    }),
  ];
}

export async function runExplorer(
  opts: { appOrigin: string; storageState: StorageState; productDomain: string; testEmail?: string; loginHosts: string[]; headless: boolean; budget: ExploreBudget; signal: AbortSignal },
  deps: { client: LlmClient; launch?: typeof ExplorerBrowser.launch; onStep: (msg: string, steps: number, tokens: number) => void },
): Promise<ExploreResult> {
  const toolRunner = deps.client.beta.messages.toolRunner;
  if (!toolRunner) throw new Error("This Claude client has no tool runner; the explorer needs the Anthropic SDK's toolRunner.");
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
  const goal = [
    `Explore the signed-in app at ${opts.appOrigin}.`,
    opts.testEmail ? `TEST_EMAIL is ${opts.testEmail}: you may send ONE test email of a campaign to it, and to nobody else.` : "TEST_EMAIL is not set: never send anything.",
    `Budget: about ${opts.budget.maxSteps} tool calls.`,
  ].join("\n");
  let storageState = opts.storageState;
  try {
    const runner = toolRunner.call(deps.client.beta.messages, {
      model: model(), max_tokens: 16000, max_iterations: opts.budget.maxSteps + CLEANUP_STEPS,
      output_config: { effort: "medium" }, system: EXPLORER_PROMPT,
      tools: explorerTools(b, st, (m) => deps.onStep(m, st.steps, tokens())),
      messages: [{ role: "user", content: goal }],
      ...fallbackParams(),
    });
    for await (const message of runner) {
      usage.input += message.usage?.input_tokens ?? 0;
      usage.output += message.usage?.output_tokens ?? 0;
      if (!budgetHit && st.steps >= opts.budget.maxSteps) budgetHit = "steps";
      if (!budgetHit && tokens() >= opts.budget.maxTokens) budgetHit = "tokens";
      if (budgetHit) st.wrapUp = true;
      if (message.stop_reason === "refusal") { stopped = "refused"; break; }
      if (opts.signal.aborted) { stopped = "cancelled"; break; }
      if (st.expired) { stopped = "session_expired"; break; }
      if (tokens() >= opts.budget.maxTokens * TOKEN_HARD_FACTOR) break;
    }
    // The runner can end right after the tool call that hit the login page (last iteration, or the model stops).
    if (stopped === "finished" && st.expired) stopped = "session_expired";
    if (stopped === "finished" && budgetHit) stopped = budgetHit;
  } finally {
    storageState = await (b as ExplorerBrowser).close?.() ?? storageState;
  }
  return { exchanges, storageState, leftovers: leftovers(guard), steps: st.steps, usage, stopped };
}
