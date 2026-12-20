import { randomUUID } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { Action, ReplayRun } from "../catalog/schema";
import type { CatalogIndex } from "../catalog/search";
import type { CatalogStore } from "../catalog/store";
import { expandSecrets, redactValue } from "../catalog/redact";
import type { ExecResult } from "../exec/executor";
import { MAX_RESULT_CHARS, pickBinding, truncate } from "../exec/executor";
import { fallbackParams, model, type LlmClient } from "../llm";
import { TOOLS, describeTool, searchTool } from "./tools";
import { systemPrompt } from "./prompt";
import { verificationEvidence } from "./verify";
import type { Usage } from "./cost";
import { shapeOf } from "../catalog/shape";
import { modelErrorText } from "./modelError";

type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

export type ChatState = {
  id: string; product: string; createdAt: string; messages: BetaMessageParam[]; runs: ReplayRun[];
  /** in-memory only: unredacted params of successful writes, for verification */
  writes: { runId: string; actionId: string; verb: string; resource: string; params: unknown; responseBody: unknown }[];
  /** Tokens across every model response of this chat (input excludes cache reads, as the API reports it). */
  usage: Usage;
};

export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; result: unknown; isError: boolean; runId?: string; blocked?: boolean; declined?: boolean }
  | { type: "approval_required"; id: string; actionId: string; name: string; params: unknown }
  | { type: "approval_expired"; id: string }
  | { type: "verified"; writeRunId: string; readRunId: string; writeActionId: string; readActionId: string }
  | { type: "done" }
  | { type: "error"; message: string };

export type AgentDeps = {
  client: LlmClient; index: CatalogIndex; store: CatalogStore;
  exec: (a: Action, p: Record<string, unknown>, prefer?: "public" | "private") => Promise<ExecResult>;
  approve: (req: { id: string; action: Action; params: unknown }) => Promise<boolean>;
  emit: (e: AgentEvent) => void;
  /** vault values (raw): replay files are scrubbed with them and the cookie / localStorage values inside the session */
  secrets?: () => string[];
  /** Role check: a string refuses the action (returned as the tool error) before approval or exec. */
  allowed?: (action: Action, method: string) => string | null;
};

const MAX_ITERATIONS = 25;
const NEEDS_APPROVAL = new Set(["delete", "send"]);

export function newChat(product: string): ChatState {
  return { id: randomUUID(), product, createdAt: new Date().toISOString(), messages: [], runs: [], writes: [], usage: { input: 0, output: 0, cacheRead: 0 } };
}

/** For runs that must not change anything (the replay suite without --writes): only read actions reach the product. */
export function readsOnly(exec: AgentDeps["exec"]): AgentDeps["exec"] {
  return async (a, p, prefer) => {
    const b = pickBinding(a, prefer);
    // GET only: a private action's verb comes from the model's label, so a "read" that POSTs could still change data.
    if (a.verb === "read" && b.method === "GET") return exec(a, p, prefer);
    return {
      ok: false, status: 0, binding: b.kind, request: { method: b.method, url: `${b.baseUrl}${b.pathTemplate}`, headers: {} }, body: null, truncated: false,
      error: { code: "BLOCKED", message: `This run is reads-only, so ${a.id} (${a.verb}, ${b.method}) was not run. Use read actions only; if an input can't be found with reads, say so.` },
    };
  };
}

/** Codes for calls that never reached the product: reported to the model, not recorded as replays. */
const NOT_A_REPLAY = new Set(["VALIDATION", "NOT_CONNECTED", "BLOCKED"]);

function clip(v: unknown): string {
  const s = JSON.stringify(v);
  return s.length > MAX_RESULT_CHARS + 2000 ? s.slice(0, MAX_RESULT_CHARS) + "…[truncated]" : s;
}

async function runTool(chat: ChatState, block: Anthropic.Beta.Messages.BetaToolUseBlock, deps: AgentDeps): Promise<ToolResult> {
  const input = (block.input ?? {}) as Record<string, any>;
  const err = (message: string): ToolResult => {
    deps.emit({ type: "tool_result", id: block.id, result: { error: message }, isError: true });
    return { type: "tool_result", tool_use_id: block.id, content: clip({ error: message }), is_error: true };
  };

  if (block.name === "search_catalog") {
    const result = searchTool(deps.index, input);
    deps.emit({ type: "tool_result", id: block.id, result, isError: false });
    return { type: "tool_result", tool_use_id: block.id, content: clip(result) };
  }
  if (block.name !== "describe_action" && block.name !== "execute_action") return err(`Unknown tool ${block.name}`);

  const action = deps.index.get(String(input.action_id ?? ""));
  if (!action) return err(`Unknown action_id "${input.action_id}". Call search_catalog to find valid ids.`);

  if (block.name === "describe_action") {
    const result = describeTool(action);
    deps.emit({ type: "tool_result", id: block.id, result, isError: false });
    return { type: "tool_result", tool_use_id: block.id, content: clip(result) };
  }

  const params = (input.params && typeof input.params === "object" ? input.params : {}) as Record<string, unknown>;
  // The label can be wrong (private verbs come from the model): a DELETE request, or an action whose verb is unclear, also asks first.
  const willRun = pickBinding(action, input.binding);
  const refused = deps.allowed?.(action, willRun.method);
  if (refused) {
    // Blocked by this app's role rule: the product was never called. Marked so activity does not count it as a failure.
    deps.emit({ type: "tool_result", id: block.id, result: { error: refused }, isError: true, blocked: true });
    return { type: "tool_result", tool_use_id: block.id, content: clip({ error: refused }), is_error: true };
  }
  if (NEEDS_APPROVAL.has(action.verb) || action.verb === "other" || willRun.method === "DELETE") {
    deps.emit({ type: "approval_required", id: block.id, actionId: action.id, name: action.name, params });
    if (!(await deps.approve({ id: block.id, action, params }))) {
      const declined = "The user declined this action. Do not retry it; ask what they want instead.";
      deps.emit({ type: "tool_result", id: block.id, result: { error: declined }, isError: true, declined: true });
      return { type: "tool_result", tool_use_id: block.id, content: clip({ error: declined }), is_error: true };
    }
  }

  const r = await deps.exec(action, params, input.binding);
  // Never reached the product (bad params, nothing connected): tell the model, but it is not a replay of the action.
  if (r.error && NOT_A_REPLAY.has(r.error.code)) {
    const result = { ok: false, status: r.status, binding: r.binding, error: r.error };
    deps.emit({ type: "tool_result", id: block.id, result, isError: true });
    return { type: "tool_result", tool_use_id: block.id, content: clip(result), is_error: true };
  }
  const known = expandSecrets(deps.secrets?.() ?? []);
  // Redact by key on the whole body first, then cut: cutting first would turn it into a string with nothing left to redact by key.
  // Committed replays keep the shape of the answer, not the user's data; verification below uses the full body in memory.
  const storedBody = truncate(shapeOf(redactValue(r.rawBody !== undefined ? r.rawBody : r.body, known))).body;
  const run: ReplayRun = {
    runId: randomUUID(), chatId: chat.id, at: new Date().toISOString(), actionId: action.id, binding: r.binding, freshAgent: true,
    params: redactValue(params, known), request: r.request, response: { status: r.status, body: storedBody }, ok: r.ok,
  };
  chat.runs.push(run);
  await deps.store.saveReplay(run);
  const readOk = r.ok && action.verb === "read";
  await deps.store.recordReplay(action.id, { runId: run.runId, at: run.at, ok: r.ok, freshAgent: true, verified: readOk, binding: r.binding });

  if (r.ok && action.verb !== "read") chat.writes.push({ runId: run.runId, actionId: action.id, verb: action.verb, resource: action.resource, params, responseBody: r.rawBody !== undefined ? r.rawBody : r.body });
  // A read can verify earlier writes; a 404 lookup counts only as evidence that something was deleted.
  if (action.verb === "read" && (r.ok || r.status === 404)) {
    const read = { body: r.rawBody !== undefined ? r.rawBody : r.body, resource: action.resource, params, status: r.status };
    for (const w of chat.writes) {
      if (!r.ok && w.verb !== "delete") continue;
      const wr = chat.runs.find((x) => x.runId === w.runId)!;
      if (wr.verifiedBy) continue;
      const evidence = verificationEvidence(w, read);
      if (evidence === null) continue;
      wr.verifiedBy = { runId: run.runId, actionId: action.id };
      wr.evidence = evidence;
      await deps.store.saveReplay(wr);
      await deps.store.recordReplay(w.actionId, { runId: wr.runId, at: wr.at, ok: true, freshAgent: true, verified: true, binding: wr.binding });
      deps.emit({ type: "verified", writeRunId: wr.runId, readRunId: run.runId, writeActionId: w.actionId, readActionId: action.id });
    }
  }

  const result = { runId: run.runId, ok: r.ok, status: r.status, binding: r.binding, ...(r.error ? { error: r.error } : {}), body: r.body, ...(r.truncated ? { truncated: true } : {}) };
  deps.emit({ type: "tool_result", id: block.id, result, isError: !r.ok, runId: run.runId });
  return { type: "tool_result", tool_use_id: block.id, content: clip(result), ...(r.ok ? {} : { is_error: true }) };
}

/** One user turn: loops model ↔ tools until the model ends its turn. */
export async function runAgentTurn(chat: ChatState, userText: string, deps: AgentDeps): Promise<void> {
  chat.messages.push({ role: "user", content: userText });
  const counts = { public: 0, private: 0, both: 0 };
  for (const a of deps.index.actions) counts[a.visibility]++;
  const system = systemPrompt(chat.product, counts);
  try {
    for (let i = 0; i < MAX_ITERATIONS; i++) {
      const res = await deps.client.beta.messages.create({
        model: model(), max_tokens: 16000, system, tools: TOOLS, messages: chat.messages,
        ...fallbackParams(),
        output_config: { effort: "medium" }, cache_control: { type: "ephemeral" },
      });
      chat.usage.input += res.usage?.input_tokens ?? 0;
      chat.usage.output += res.usage?.output_tokens ?? 0;
      chat.usage.cacheRead += res.usage?.cache_read_input_tokens ?? 0;
      if (res.stop_reason === "refusal") {
        deps.emit({ type: "error", message: "The model declined this request." });
        return;
      }
      chat.messages.push({ role: "assistant", content: res.content as any });
      for (const b of res.content) if (b.type === "text" && b.text.trim()) deps.emit({ type: "text", text: b.text });
      if (res.stop_reason === "pause_turn") continue;
      const uses = res.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use");
      if (res.stop_reason !== "tool_use" || uses.length === 0) {
        // A truncated reply can end on a tool_use; pair it with an error result so the history stays valid for the next turn.
        if (uses.length) chat.messages.push({ role: "user", content: uses.map((u) => ({ type: "tool_result" as const, tool_use_id: u.id, content: "Not run: the reply was cut off before this call was complete.", is_error: true })) });
        if (res.stop_reason === "max_tokens") deps.emit({ type: "error", message: "The reply hit the token limit." });
        deps.emit({ type: "done" });
        return;
      }
      const results: ToolResult[] = [];
      for (const u of uses) {
        deps.emit({ type: "tool_call", id: u.id, name: u.name, input: u.input });
        try {
          results.push(await runTool(chat, u, deps));
        } catch (e) {
          const message = `Tool failed: ${(e as Error).message}`;
          deps.emit({ type: "tool_result", id: u.id, result: { error: message }, isError: true });
          results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify({ error: message }), is_error: true });
        }
      }
      chat.messages.push({ role: "user", content: results });
    }
    deps.emit({ type: "error", message: `Stopped after ${MAX_ITERATIONS} steps.` });
  } catch (e) {
    deps.emit({ type: "error", message: modelErrorText(e) });
  }
}
