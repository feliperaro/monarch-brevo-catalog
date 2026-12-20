import type { AgentEvent } from "./api";

export type ApprovalItem = { kind: "approval"; id: string; actionId: string; name: string; params: unknown; state?: "approved" | "declined" | "expired" };
export type Item =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | { kind: "tool"; id: string; name: string; input: unknown; result?: unknown; isError?: boolean; runId?: string }
  | ApprovalItem
  | { kind: "verified"; writeActionId: string; readActionId: string; writeRunId: string }
  | { kind: "error"; text: string };

/** Folds one agent event into the chat's items. */
export function chatReducer(xs: Item[], e: AgentEvent): Item[] {
  switch (e.type) {
    case "text": return [...xs, { kind: "assistant", text: e.text }];
    case "tool_call": return [...xs, { kind: "tool", id: e.id, name: e.name, input: e.input }];
    case "tool_result": return xs.map((x) => (x.kind === "tool" && x.id === e.id ? { ...x, result: e.result, isError: e.isError, runId: e.runId } : x));
    case "approval_required": return [...xs, { kind: "approval", id: e.id, actionId: e.actionId, name: e.name, params: e.params }];
    case "approval_expired": return xs.map((x) => (x.kind === "approval" && x.id === e.id ? { ...x, state: "expired" } : x));
    case "verified": return [...xs, { kind: "verified", writeActionId: e.writeActionId, readActionId: e.readActionId, writeRunId: e.writeRunId }];
    case "error": return [...xs, { kind: "error", text: e.message }];
    default: return xs;
  }
}

/** The line an answered approval card shows instead of its buttons; null while it waits. */
export function approvalNote(it: ApprovalItem): string | null {
  if (it.state === "approved") return "Approved.";
  if (it.state === "declined") return "Declined: not run.";
  if (it.state === "expired") return "Expired: not run, no answer within 15 minutes. Ask again to retry.";
  return null;
}
