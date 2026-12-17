import type Anthropic from "@anthropic-ai/sdk";
import type { Action } from "../catalog/schema";
import type { CatalogIndex } from "../catalog/search";

export const TOOLS: Anthropic.Beta.Messages.BetaTool[] = [
  {
    name: "search_catalog",
    description: "Search the product's action catalog by intent. Returns up to 8 actions with id, name, verb, visibility and a short description.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What the user wants to do, in plain words" },
        visibility: { type: "string", enum: ["public", "private", "both"], description: "Optional filter" },
      },
      required: ["query"],
    },
  },
  {
    name: "describe_action",
    description: "Get one action's full definition: input schema per binding (public API and/or private web-app request) and capture evidence ids.",
    input_schema: { type: "object", properties: { action_id: { type: "string" } }, required: ["action_id"] },
  },
  {
    name: "execute_action",
    description: "Execute a catalog action. params must match the binding's input schema (see describe_action). Returns status, the (truncated) response body and a runId.",
    input_schema: {
      type: "object",
      properties: {
        action_id: { type: "string" },
        params: { type: "object", description: "Input values keyed by param name" },
        binding: { type: "string", enum: ["public", "private"], description: "Which binding to use; defaults to public when available" },
      },
      required: ["action_id", "params"],
    },
  },
];

export const summarize = (a: Action) => ({
  id: a.id, name: a.name, verb: a.verb, visibility: a.visibility, resource: a.resource,
  description: a.description.length > 180 ? a.description.slice(0, 180) + "…" : a.description,
});

export function searchTool(index: CatalogIndex, input: { query?: string; visibility?: "public" | "private" | "both" }) {
  const results = index.search(String(input.query ?? ""), { visibility: input.visibility, limit: 8 }).map(summarize);
  return results.length ? { results } : { results, hint: "No match. Try other words (resource names like contacts, lists, campaigns, templates, senders)." };
}

export function describeTool(a: Action) {
  return {
    ...summarize(a),
    description: a.description,
    bindings: a.bindings.map((b) => ({
      kind: b.kind, method: b.method, url: `${b.baseUrl}${b.pathTemplate}`, auth: b.auth.type, inputSchema: b.inputSchema,
      ...(b.source.type === "capture" ? { captureIds: b.source.captureIds } : { operationId: b.source.operationId, source: b.source.type }),
    })),
    replay: a.replay.status,
  };
}
