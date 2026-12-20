import { test, expect, beforeEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentTurn, newChat, type AgentEvent } from "../../server/agent/loop";
import { CatalogIndex } from "../../server/catalog/search";
import { CatalogStore } from "../../server/catalog/store";
import type { ExecResult } from "../../server/exec/executor";
import type { Action } from "../../server/catalog/schema";
import type { LlmClient } from "../../server/llm";
import { action } from "../fixtures/actions";

const createContact = action({ id: "contacts.createContact", name: "Create a contact", verb: "create" });
const getContact = action({ id: "contacts.getContactInfo", name: "Get a contact's details", verb: "read" });
const deleteContact = action({ id: "contacts.deleteContact", name: "Delete a contact", verb: "delete" });
const actions = [createContact, getContact, deleteContact];

let n = 0;
const toolUse = (name: string, input: unknown, extra: unknown[] = []) => ({
  id: `msg${n}`, type: "message", role: "assistant", model: "m", stop_reason: "tool_use", usage: {},
  content: [...extra, { type: "tool_use", id: `tu${++n}`, name, input }],
});
const endTurn = (text: string) => ({ id: "m", type: "message", role: "assistant", model: "m", stop_reason: "end_turn", usage: {}, content: [{ type: "text", text }] });

function scriptedClient(responses: unknown[]) {
  const calls: any[] = [];
  const client = {
    beta: { messages: { create: async (p: any) => { calls.push(structuredClone(p)); const r = responses.shift(); if (!r) throw new Error("script exhausted"); return r; } } },
    messages: { parse: async () => { throw new Error("unused"); } },
  } as unknown as LlmClient;
  return { client, calls };
}

let store: CatalogStore, events: AgentEvent[], execCalls: { id: string; params: unknown }[], deps: any;
beforeEach(async () => {
  store = new CatalogStore(mkdtempSync(join(tmpdir(), "loop-")), "brevo");
  await store.upsertActions(actions);
  events = []; execCalls = [];
  deps = {
    index: new CatalogIndex(actions), store, emit: (e: AgentEvent) => events.push(e),
    approve: async () => true,
    exec: async (a: Action, p: Record<string, unknown>): Promise<ExecResult> => {
      execCalls.push({ id: a.id, params: p });
      const body = a.id === "contacts.getContactInfo" ? { email: "eduardo@example.com", id: 9 } : { id: 9 };
      return { ok: true, status: a.verb === "read" ? 200 : 201, binding: "public", request: { method: "POST", url: "https://api.brevo.com/v3/x", headers: {} }, body, truncated: false };
    },
  };
});

test("search → execute → read → verified event and replays saved", async () => {
  const { client } = scriptedClient([
    toolUse("search_catalog", { query: "create contact" }),
    toolUse("execute_action", { action_id: "contacts.createContact", params: { email: "eduardo@example.com" } }),
    toolUse("execute_action", { action_id: "contacts.getContactInfo", params: { identifier: "eduardo@example.com" } }),
    endTurn("Done: Eduardo was created and verified."),
  ]);
  const chat = newChat("brevo");
  await runAgentTurn(chat, "Create a contact for Eduardo", { ...deps, client });
  const types = events.map((e) => e.type);
  expect(types).toEqual(expect.arrayContaining(["tool_call", "tool_result", "verified", "text", "done"]));
  const replays = await store.listReplays();
  expect(replays).toHaveLength(2);
  const write = replays.find((r) => r.actionId === "contacts.createContact")!;
  expect(write).toMatchObject({ freshAgent: true, ok: true, chatId: chat.id, verifiedBy: { actionId: "contacts.getContactInfo" } });
  const cat = await store.load();
  expect(cat.actions.find((a) => a.id === "contacts.createContact")!.replay.status).toBe("verified");
  expect(cat.actions.find((a) => a.id === "contacts.getContactInfo")!.replay.status).toBe("verified");
});

test("search_catalog results reach the model as a tool_result with ids", async () => {
  const { client, calls } = scriptedClient([toolUse("search_catalog", { query: "create contact" }), endTurn("ok")]);
  await runAgentTurn(newChat("brevo"), "hi", { ...deps, client });
  const lastUser = calls[1].messages.at(-1);
  expect(lastUser.role).toBe("user");
  expect(lastUser.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "tu" + n });
  expect(JSON.stringify(lastUser.content[0].content)).toContain("contacts.createContact");
});

test("delete actions require approval; denial returns an is_error tool_result and no exec", async () => {
  const { client, calls } = scriptedClient([toolUse("execute_action", { action_id: "contacts.deleteContact", params: { identifier: "x@example.com" } }), endTurn("ok")]);
  await runAgentTurn(newChat("brevo"), "delete", { ...deps, client, approve: async () => false });
  expect(events.some((e) => e.type === "approval_required")).toBe(true);
  expect(execCalls).toHaveLength(0);
  const tr = calls[1].messages.at(-1).content[0];
  expect(tr.is_error).toBe(true);
  expect(JSON.stringify(tr.content)).toMatch(/declined/i);
});

test("unknown action_id → is_error result that points to search_catalog", async () => {
  const { client, calls } = scriptedClient([toolUse("execute_action", { action_id: "nope", params: {} }), endTurn("ok")]);
  await runAgentTurn(newChat("brevo"), "x", { ...deps, client });
  const tr = calls[1].messages.at(-1).content[0];
  expect(tr.is_error).toBe(true);
  expect(JSON.stringify(tr.content)).toContain("search_catalog");
});

test("all tool_results of one assistant turn go back in a single user message", async () => {
  const two = toolUse("describe_action", { action_id: "contacts.createContact" }, [{ type: "tool_use", id: "tuX", name: "search_catalog", input: { query: "contact" } }]);
  const { client, calls } = scriptedClient([two, endTurn("ok")]);
  await runAgentTurn(newChat("brevo"), "x", { ...deps, client });
  const last = calls[1].messages.at(-1);
  expect(last.content.map((b: any) => b.tool_use_id)).toEqual(["tuX", "tu" + n]);
});

test("refusal stop_reason emits an error and stops", async () => {
  const { client } = scriptedClient([{ ...endTurn(""), stop_reason: "refusal", content: [] }]);
  await runAgentTurn(newChat("brevo"), "x", { ...deps, client });
  expect(events.at(-1)).toMatchObject({ type: "error" });
});

test("request uses fallbacks 'default', effort medium, no forced tool_choice, prompt caching", async () => {
  const { client, calls } = scriptedClient([endTurn("hi")]);
  await runAgentTurn(newChat("brevo"), "x", { ...deps, client });
  expect(calls[0]).toMatchObject({ fallbacks: "default", betas: ["server-side-fallback-2026-07-01"], output_config: { effort: "medium" }, cache_control: { type: "ephemeral" } });
  expect(calls[0].tool_choice).toBeUndefined();
  expect(calls[0].thinking).toBeUndefined();
  expect(calls[0].tools.map((t: any) => t.name)).toEqual(["search_catalog", "describe_action", "execute_action"]);
});

test("a second turn in the same chat keeps history; a new chat starts empty", async () => {
  const chat = newChat("brevo");
  const { client, calls } = scriptedClient([endTurn("one"), endTurn("two")]);
  await runAgentTurn(chat, "first", { ...deps, client });
  await runAgentTurn(chat, "second", { ...deps, client });
  expect(calls[1].messages.map((m: any) => m.role)).toEqual(["user", "assistant", "user"]);
  expect(newChat("brevo").messages).toEqual([]);
});

test("stored replay body is a shape, yet the write is verified with evidence", async () => {
  const { client } = scriptedClient([
    toolUse("execute_action", { action_id: "contacts.createContact", params: { email: "eduardo@example.com" } }),
    toolUse("execute_action", { action_id: "contacts.getContactInfo", params: { limit: 10 } }),
    endTurn("ok"),
  ]);
  const exec = async (a: Action): Promise<ExecResult> => {
    const body = a.verb === "read" ? { contacts: [{ email: "eduardo@example.com", firstName: "Eduardo" }] } : { id: 9 };
    return { ok: true, status: a.verb === "read" ? 200 : 201, binding: "public", request: { method: "POST", url: "https://api.brevo.com/v3/x", headers: {} }, body, truncated: false };
  };
  await runAgentTurn(newChat("brevo"), "Create Eduardo", { ...deps, exec, client });
  const replays = await store.listReplays();
  const read = replays.find((r) => r.actionId === "contacts.getContactInfo")!;
  const write = replays.find((r) => r.actionId === "contacts.createContact")!;
  expect(read.response.body).toEqual({ contacts: [{ email: "<string>", firstName: "<string>" }] });
  expect(write).toMatchObject({ verifiedBy: { actionId: "contacts.getContactInfo" }, evidence: "eduardo@example.com" });
});

test("chat.usage adds up every response's tokens", async () => {
  const usage = { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 50 };
  const { client } = scriptedClient([
    { ...toolUse("search_catalog", { query: "contact" }), usage },
    { ...endTurn("done"), usage },
  ]);
  const chat = newChat("brevo");
  await runAgentTurn(chat, "find contacts", { ...deps, client });
  expect(chat.usage).toEqual({ input: 200, output: 20, cacheRead: 100 });
});

test("allowed() refuses before approval", async () => {
  const { client, calls } = scriptedClient([toolUse("execute_action", { action_id: "contacts.deleteContact", params: { identifier: "x@example.com" } }), endTurn("ok")]);
  let approved = 0;
  const allowed = (a: Action) => (a.verb === "delete" ? "this action needs an admin" : null);
  await runAgentTurn(newChat("brevo"), "delete", { ...deps, client, allowed, approve: async () => { approved++; return true; } });
  expect(approved).toBe(0);
  expect(execCalls).toHaveLength(0);
  expect(events.some((e) => e.type === "approval_required")).toBe(false);
  const tr = calls[1].messages.at(-1).content[0];
  expect(tr.is_error).toBe(true);
  expect(JSON.stringify(tr.content)).toContain("this action needs an admin");
  expect(events.some((e) => e.type === "tool_result" && e.blocked === true)).toBe(true);
});

test("a model call refused for no credit ends the turn with the plain explanation", async () => {
  const client = { beta: { messages: { create: async () => { throw Object.assign(new Error("400 Your credit balance is too low to access the Anthropic API."), { status: 400, error: { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } } }); } } } } as unknown as LlmClient;
  await runAgentTurn(newChat("brevo"), "hi", { ...deps, client });
  const err = events.find((e) => e.type === "error") as { message: string };
  expect(err.message).toMatch(/^The model's account is out of credit\./);
});

test("a declined approval is reported as declined, not as a failure", async () => {
  const { client } = scriptedClient([toolUse("execute_action", { action_id: "contacts.deleteContact", params: { identifier: "x@example.com" } }), endTurn("ok")]);
  await runAgentTurn(newChat("brevo"), "delete", { ...deps, client, approve: async () => false });
  const tr = events.find((e) => e.type === "tool_result") as any;
  expect(tr.isError).toBe(true);
  expect(tr.declined).toBe(true);
});
