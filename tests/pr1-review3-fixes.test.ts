/** Regression tests for the third PR #1 review (one describe per finding). */
import { describe, test, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "../server/vault";
import { CatalogStore } from "../server/catalog/store";
import { CatalogIndex } from "../server/catalog/search";
import { expandSecrets } from "../server/catalog/redact";
import { isVerifiedBy } from "../server/agent/verify";
import { newChat, readsOnly, runAgentTurn, type AgentDeps, type AgentEvent } from "../server/agent/loop";
import { pickAppPage, startLogin } from "../server/connect/session";
import { openApiToActions, type OpenAPIDoc } from "../server/discovery/openapi";
import { clusterExchanges, type RawExchange } from "../server/discovery/normalize";
import { buildRequest, executeAction, type ExecResult } from "../server/exec/executor";
import type { LlmClient } from "../server/llm";
import type { Action } from "../server/catalog/schema";
import { action, privBinding, pubBinding } from "./fixtures/actions";

const tmp = () => mkdtempSync(join(tmpdir(), "pr1c-"));
const msg = (stop: string, content: unknown[]) => ({ id: "m", type: "message", role: "assistant", model: "m", stop_reason: stop, usage: {}, content });
const result = (body: unknown, extra: Partial<ExecResult> = {}): ExecResult => ({ ok: true, status: 200, binding: "public", request: { method: "GET", url: "https://api.brevo.com/v3/x", headers: {} }, body, truncated: false, ...extra });
function scripted(calls: [string, unknown][]) {
  const responses = [...calls.map(([id, params], i) => msg("tool_use", [{ type: "tool_use", id: `t${i}`, name: "execute_action", input: { action_id: id, params } }])), msg("end_turn", [{ type: "text", text: "done" }])];
  return { beta: { messages: { create: async () => responses.shift() } }, messages: {} } as unknown as LlmClient;
}
async function chat(actions: Action[], calls: [string, unknown][], deps: Partial<AgentDeps>) {
  const store = new CatalogStore(tmp(), "brevo");
  await store.upsertActions(actions);
  const events: AgentEvent[] = [];
  await runAgentTurn(newChat("brevo"), "go", { client: scripted(calls), store, index: new CatalogIndex(actions), emit: (e) => events.push(e), approve: async () => true, exec: async () => result({}), ...deps });
  return { store, events };
}
const email = "mc-test-a@example.com";

describe("1 · deletes are verified by absence, updates by their new values", () => {
  const del = { verb: "delete" as const, params: { identifier: email }, resource: "contacts" };
  test("a targeted lookup that no longer finds the item verifies the delete; one that still finds it does not", () => {
    expect(isVerifiedBy(del, { body: { contacts: [] }, params: { email }, resource: "contacts" })).toBe(true);
    expect(isVerifiedBy(del, { body: { contacts: [{ email }] }, params: { email }, resource: "contacts" })).toBe(false);
    expect(isVerifiedBy(del, { body: { email, id: 7 }, params: { identifier: email }, resource: "contacts" })).toBe(false);
  });
  test("a lookup that answers 404 verifies; an untargeted read proves nothing", () => {
    expect(isVerifiedBy(del, { body: { code: "document_not_found" }, params: { identifier: email }, resource: "contacts", status: 404 })).toBe(true);
    expect(isVerifiedBy(del, { body: { contacts: [] }, params: {}, resource: "contacts" })).toBe(false);
  });
  test("an update needs its new value in the read, not just the id", () => {
    const upd = { verb: "update" as const, params: { contactId: 5, name: "mc-test renamed" }, responseBody: { id: 5 }, resource: "contacts" };
    expect(isVerifiedBy(upd, { body: { id: 5, name: "old name" }, resource: "contacts" })).toBe(false);
    expect(isVerifiedBy(upd, { body: { id: 5, name: "mc-test renamed" }, resource: "contacts" })).toBe(true);
  });
  test("in a chat, a delete followed by a 404 lookup is marked verified", async () => {
    const d = action({ id: "contacts.delete", verb: "delete", resource: "contacts" });
    const g = action({ id: "contacts.get", verb: "read", resource: "contacts" });
    const results = [result(null, { status: 204 }), result({ code: "document_not_found" }, { ok: false, status: 404, error: { code: "HTTP", message: "HTTP 404" } })];
    const { events } = await chat([d, g], [["contacts.delete", { identifier: email }], ["contacts.get", { identifier: email }]], { exec: async () => results.shift()! });
    expect(events.some((e) => e.type === "verified" && e.writeActionId === "contacts.delete")).toBe(true);
  });
});

describe("2 · ids are matched in the parsed read, never by regex over cut text", () => {
  test("a timestamp containing 42 in a cut-off read does not verify contact 42", () => {
    expect(isVerifiedBy({ params: {}, responseBody: { id: 42 }, resource: "contacts" }, { body: '[{"id":7,"modifiedAt":"2026-12-17T10:42:07Z"}…[truncated]', resource: "contacts" })).toBe(false);
  });
  test("the loop verifies against the full read body", async () => {
    const w = action({ id: "contacts.create", verb: "create", resource: "contacts" });
    const r = action({ id: "contacts.list", verb: "read", resource: "contacts" });
    const results = [result({ id: 42 }), result("…cut…[truncated]", { truncated: true, rawBody: { contacts: [{ id: 42 }] } })];
    const { events } = await chat([w, r], [["contacts.create", { email: "x@example.com" }], ["contacts.list", {}]], { exec: async () => results.shift()! });
    expect(events.some((e) => e.type === "verified")).toBe(true);
  });
});

describe("3 · reads-only means GET only", () => {
  test("an action labelled read that sends POST is refused", async () => {
    let called = 0;
    const exec = readsOnly(async () => { called++; return result({}); });
    const r = await exec(action({ id: "campaigns.dup", verb: "read", visibility: "private", bindings: [privBinding({ method: "POST" })] }), {}, "private");
    expect(r.error?.code).toBe("BLOCKED");
    expect(called).toBe(0);
  });
});

describe("4 · 'I'm signed in' picks a page of the product, never a blank tab or an SSO popup", () => {
  test("the most recent http(s) page on the product's domain, off the login host", () => {
    const login = "https://login.brevo.com/";
    expect(pickAppPage(["https://login.brevo.com/x", "https://app.brevo.com/dashboard", "about:blank", "https://accounts.google.com/o/oauth2"], login)).toBe("https://app.brevo.com/dashboard");
    expect(pickAppPage(["https://login.brevo.com/x", "about:blank", "chrome-error://chromewebdata/"], login)).toBeUndefined();
  });
});

describe("5 · a bad login URL never opens a browser", () => {
  test("startLogin rejects before launching", async () => {
    let launched = 0;
    const launch = async () => { launched++; throw new Error("should not launch"); };
    await expect(startLogin("brevo", "app.brevo.com", launch as any)).rejects.toThrow(/URL/i);
    await expect(startLogin("brevo", "", launch as any)).rejects.toThrow(/URL/i);
    expect(launched).toBe(0);
  });
});

describe("6 · urlencoded and multipart bodies are told apart", () => {
  const spec = { openapi: "3.1.0", info: { title: "t", version: "1" }, servers: [{ url: "https://api.x.com/v1" }], paths: {
    "/token": { post: { operationId: "token", requestBody: { content: { "application/x-www-form-urlencoded": { schema: { type: "object", properties: { grant_type: { type: "string" } } } } } } } },
    "/files": { post: { operationId: "upload", requestBody: { content: { "multipart/form-data": { schema: { type: "object", properties: { file: { type: "string" } } } } } } } },
  } } as unknown as OpenAPIDoc;
  test("urlencoded is sent as a URL-encoded string; multipart as FormData", () => {
    const [tok, up] = ["token", "upload"].map((op) => openApiToActions(spec, { product: "x" }).find((a) => (a.bindings[0].source as any).operationId === op)!.bindings[0]);
    expect([tok.contentType, up.contentType]).toEqual(["form", "multipart"]);
    const t = buildRequest(tok, { grant_type: "client_credentials" }, { apiKey: "k", vault: null as any });
    expect(t.init.body).toBe("grant_type=client_credentials");
    expect(new Headers(t.init.headers).get("content-type")).toBe("application/x-www-form-urlencoded");
    expect(buildRequest(up, { file: "abc" }, { apiKey: "k", vault: null as any }).init.body).toBeInstanceOf(FormData);
  });
});

describe("7 · only the five HTTP methods become endpoints", () => {
  test("HEAD and OPTIONS calls are not clustered", () => {
    const e = (method: string): RawExchange => ({ at: "t", pageUrl: "https://app.brevo.com/", method, url: "https://app.brevo.com/api/export/1", requestHeaders: {}, status: 200, responseHeaders: { "content-type": "application/json" }, responseBody: "{}", resourceType: "fetch" });
    expect(clusterExchanges([e("HEAD"), e("OPTIONS"), e("GET")], "https://app.brevo.com").map((c) => c.method)).toEqual(["GET"]);
  });
});

describe("8 · a parameter declared on the path and the operation counts once", () => {
  test("operation-level wins; required has no duplicates and the action runs", async () => {
    const spec = { openapi: "3.1.0", info: { title: "t", version: "1" }, servers: [{ url: "https://api.brevo.com/v3" }], paths: {
      "/lists/{listId}": { parameters: [{ name: "listId", in: "path", required: true, schema: { type: "integer" }, description: "path level" }],
        get: { operationId: "getList", parameters: [{ name: "listId", in: "path", required: true, schema: { type: "integer" }, description: "operation level" }] } },
    } } as unknown as OpenAPIDoc;
    const [a] = openApiToActions(spec, { product: "brevo" });
    expect(a.bindings[0].inputSchema.required).toEqual(["listId"]);
    expect(a.bindings[0].params).toEqual([{ name: "listId", in: "path", pointer: "listId" }]);
    expect((a.bindings[0].inputSchema.properties as any).listId.description).toBe("operation level");
    const vault = await Vault.open(join(tmp(), "v.enc"), randomBytes(32));
    await vault.set("brevo:apiKey", "k");
    const r = await executeAction(a, { listId: 3 }, { vault, product: "brevo", fetch: (async () => Response.json({ id: 3 })) as typeof fetch });
    expect(r.ok).toBe(true);
  });
});

describe("9 · only credential-like session values count as secrets", () => {
  test("plain localStorage and cookie values are not secrets; tokens, httpOnly and credential-named ones are", () => {
    const ss = {
      cookies: [
        { name: "layout", value: "default-view", httpOnly: false },
        { name: "uid", value: "12345678", httpOnly: true },
        { name: "XSRF-TOKEN", value: "abc123xsrf", httpOnly: false },
      ],
      origins: [{ origin: "https://app.brevo.com", localStorage: [
        { name: "lastSection", value: "contacts" },
        { name: "theme", value: "dark-mode-v2" },
        { name: "authToken", value: "short123" },
        { name: "state", value: "eyJhbGciOiJIUzI1NiJ9.e30.abc123def456" },
      ] }],
    };
    const known = expandSecrets([JSON.stringify(ss)]);
    for (const plain of ["contacts", "default-view", "dark-mode-v2"]) expect(known).not.toContain(plain);
    for (const secret of ["12345678", "abc123xsrf", "short123", "eyJhbGciOiJIUzI1NiJ9.e30.abc123def456"]) expect(known).toContain(secret);
  });
});
