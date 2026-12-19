/** Regression tests for the second PR #1 review (one describe per finding). */
import { describe, test, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "../server/vault";
import { CatalogStore } from "../server/catalog/store";
import { CatalogIndex } from "../server/catalog/search";
import { openApiToActions, type OpenAPIDoc } from "../server/discovery/openapi";
import { headerRecipes } from "../server/discovery/authRecipe";
import { startDiscovery, type DiscoveryJob } from "../server/discovery/job";
import { linksOn } from "../server/discovery/crawler";
import type { Label } from "../server/discovery/label";
import type { RawExchange } from "../server/discovery/normalize";
import { buildRequest, type ExecResult } from "../server/exec/executor";
import { newChat, readsOnly, runAgentTurn, type AgentDeps, type AgentEvent } from "../server/agent/loop";
import { createApp } from "../server/app";
import type { LlmClient } from "../server/llm";
import { UserStore } from "../server/auth/users";
import { signIn } from "./helpers/session";
import type { Action, Catalog } from "../server/catalog/schema";
import { action, privBinding, pubBinding } from "./fixtures/actions";
import { storageState } from "./fixtures/exchanges";

const tmp = () => mkdtempSync(join(tmpdir(), "pr1b-"));
const origin = "https://app.brevo.com";
const ex = (o: Partial<RawExchange> & Pick<RawExchange, "method" | "url">): RawExchange => ({
  at: "2026-12-17T00:00:00Z", pageUrl: origin + "/segments", status: 200, resourceType: "fetch",
  requestHeaders: { accept: "application/json", "content-type": "application/json" }, responseHeaders: { "content-type": "application/json" }, responseBody: '{"id":44}', ...o,
});
const lbl = (over: Partial<Label> = {}): Label => ({ isBusinessAction: true, id: "segments.create", name: "Create a segment", description: "d", resource: "segments", verb: "create", sameAsOperationId: null,
  params: [{ name: "name", in: "body", pointer: "/name", description: "", required: true }], ...over });
const finished = (job: DiscoveryJob) => new Promise<void>((r) => { if (job.finished) r(); job.subscribe((e) => { if (e.type === "done" || e.type === "error") r(); }); });
const msg = (stop: string, content: unknown[]) => ({ id: "m", type: "message", role: "assistant", model: "m", stop_reason: stop, usage: {}, content });
const okResult = (body: unknown, extra: Partial<ExecResult> = {}): ExecResult => ({ ok: true, status: 200, binding: "public", request: { method: "GET", url: "https://api.brevo.com/v3/x", headers: {} }, body, truncated: false, ...extra });

/** A model that calls execute_action for each [actionId, params, binding?] in turn, then ends. */
function scripted(calls: [string, unknown, string?][]) {
  const responses = [
    ...calls.map(([id, params, binding], i) => msg("tool_use", [{ type: "tool_use", id: `t${i}`, name: "execute_action", input: { action_id: id, params, ...(binding ? { binding } : {}) } }])),
    msg("end_turn", [{ type: "text", text: "done" }]),
  ];
  return { beta: { messages: { create: async () => responses.shift() } }, messages: {} } as unknown as LlmClient;
}
async function chat(actions: Action[], calls: [string, unknown, string?][], deps: Partial<AgentDeps>) {
  const store = new CatalogStore(tmp(), "brevo");
  await store.upsertActions(actions);
  const events: AgentEvent[] = [];
  await runAgentTurn(newChat("brevo"), "go", { client: scripted(calls), store, index: new CatalogIndex(actions), emit: (e) => events.push(e), approve: async () => true, exec: async () => okResult({}), ...deps });
  return { store, events };
}

describe("1 · public deletes sent as POST are deletes", () => {
  const spec = { openapi: "3.1.0", info: { title: "t", version: "1" }, servers: [{ url: "https://api.brevo.com/v3" }], paths: {
    "/smtp/deleteHardbounces": { post: { operationId: "deleteHardbounces", summary: "Delete hardbounces", tags: ["Transactional emails"] } },
    "/contacts/lists/{listId}/contacts/remove": { post: { operationId: "removeContactFromList", summary: "Delete a contact from a list", tags: ["Contacts"] } },
    "/objects/{object_type}/batch/delete": { post: { operationId: "batchDeleteObjectRecords", summary: "Delete multiple object records", tags: ["Custom objects"] } },
    "/contacts": { post: { operationId: "createContact", summary: "Create a contact", tags: ["Contacts"] } },
  } } as unknown as OpenAPIDoc;
  test("delete/remove wording on a POST gives verb delete; a plain create stays create", () => {
    const verbs = Object.fromEntries(openApiToActions(spec, { product: "brevo" }).map((a) => [(a.bindings[0].source as any).operationId, a.verb]));
    expect(verbs).toEqual({ deleteHardbounces: "delete", removeContactFromList: "delete", batchDeleteObjectRecords: "delete", createContact: "create" });
  });
  test("the committed Brevo catalog has no delete/remove POST outside the delete verb", () => {
    const c: Catalog = JSON.parse(readFileSync(join(__dirname, "..", "catalog", "brevo", "catalog.json"), "utf8"));
    const wrong = c.actions.filter((a) => a.bindings.some((b) => b.kind === "public" && b.method === "POST" && /delete|remove/i.test(b.pathTemplate)) && a.verb !== "delete").map((a) => a.id);
    expect(wrong).toEqual([]);
  });
});

describe("2 · approval follows the request, not only the label", () => {
  test("a private DELETE labelled 'update' and any action labelled 'other' ask first", async () => {
    const asked: string[] = [];
    const del = action({ id: "segments.drop", verb: "update", visibility: "private", bindings: [privBinding({ method: "DELETE", pathTemplate: "/internal/segments/{id}" })] });
    const other = action({ id: "misc.thing", verb: "other" });
    await chat([del, other], [["segments.drop", { email: "a@example.com" }, "private"], ["misc.thing", { email: "a@example.com" }]], { approve: async ({ action: a }) => { asked.push(a.id); return false; } });
    expect(asked).toEqual(["segments.drop", "misc.thing"]);
  });
});

describe("3 · a reads-only run cannot write", () => {
  test("readsOnly refuses non-read actions without calling the product, and the refusal is not a replay", async () => {
    let called = 0;
    const exec = readsOnly(async () => { called++; return okResult({}); });
    const w = action({ id: "lists.create", verb: "create" });
    const r = action({ id: "lists.get", verb: "read", bindings: [pubBinding({ method: "GET" })] });
    const { store } = await chat([w, r], [["lists.create", { email: "a@example.com" }], ["lists.get", {}]], { exec });
    expect(called).toBe(1);
    const acts = (await store.load()).actions;
    expect(acts.find((a) => a.id === "lists.create")!.replay.runs).toEqual([]);
    expect(acts.find((a) => a.id === "lists.get")!.replay.runs).toHaveLength(1);
  });
});

describe("4 · labelling prompts never carry session values", () => {
  test("a cookie value in a path or a plain-named body field is redacted before it reaches the model", async () => {
    const prompts: string[] = [];
    const client = { beta: { messages: {} }, messages: { parse: async (p: any) => { prompts.push(JSON.stringify(p.messages)); return { stop_reason: "end_turn", parsed_output: lbl() }; } } } as unknown as LlmClient;
    const ss = { cookies: [{ ...storageState.cookies[1], name: "st", value: "SESSIONVALabc" }], origins: [] };
    const dir = tmp();
    const vault = await Vault.open(join(dir, "v.enc"), randomBytes(32));
    await vault.set("brevo:storageState", JSON.stringify(ss));
    await vault.set("brevo:appOrigin", origin);
    const deps = { vault, store: new CatalogStore(join(dir, "c"), "brevo"), client, findSpecs: async () => null,
      crawlFn: async (o: any) => { o.onExchange(ex({ method: "POST", url: origin + "/ajax/w/SESSIONVALabc/campaigns?v=SESSIONVALabc", requestBody: JSON.stringify({ name: "x", st: "SESSIONVALabc" }) })); } };
    await finished(startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "full" }, deps));
    expect(prompts.length).toBe(1);
    expect(prompts[0]).not.toContain("SESSIONVALabc");
  });
});

describe("5 · the crawl's refreshed session is saved and used", () => {
  test("a CSRF cookie rotated during the crawl is recognised and stored back", async () => {
    const fresh = { cookies: [{ ...storageState.cookies[0], value: "ROTATED-xsrf-999" }, storageState.cookies[1]], origins: [] };
    const dir = tmp();
    const vault = await Vault.open(join(dir, "v.enc"), randomBytes(32));
    await vault.set("brevo:storageState", JSON.stringify(storageState));
    await vault.set("brevo:appOrigin", origin);
    const store = new CatalogStore(join(dir, "c"), "brevo");
    const client = { beta: { messages: {} }, messages: { parse: async () => ({ stop_reason: "end_turn", parsed_output: lbl() }) } } as unknown as LlmClient;
    const deps = { vault, store, client, findSpecs: async () => null,
      crawlFn: async (o: any) => {
        o.onExchange(ex({ method: "POST", url: origin + "/api/segments", requestBody: '{"name":"a"}', requestHeaders: { "content-type": "application/json", "x-xsrf-token": "ROTATED-xsrf-999" } }));
        return fresh;
      } };
    await finished(startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "full" }, deps));
    const b = (await store.load()).actions[0].bindings[0];
    expect(b.auth.type === "session" && b.auth.headers.find((h) => h.name === "x-xsrf-token")!.source).toEqual({ kind: "cookie", cookie: "XSRF-TOKEN" });
    expect(JSON.parse(vault.get("brevo:storageState")!).cookies[0].value).toBe("ROTATED-xsrf-999");
  });
});

describe("6 · cookie-mirrored headers work across hosts", () => {
  test("a host-only cookie of the app is still sent as a header to its API host", async () => {
    const ss = { cookies: [{ name: "XSRF-TOKEN", value: "tok-123456", domain: "app.example.com", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" as const }], origins: [] };
    const b = privBinding({ baseUrl: "https://api.example.com", auth: { type: "session", ref: "x:storageState", headers: [{ name: "x-xsrf-token", source: { kind: "cookie", cookie: "XSRF-TOKEN" } }] } });
    const vault = await Vault.open(join(tmp(), "v.enc"), randomBytes(32));
    const { init } = buildRequest(b, { email: "a@example.com" }, { storageState: ss, vault });
    expect(new Headers(init.headers).get("x-xsrf-token")).toBe("tok-123456");
    expect(new Headers(init.headers).get("cookie")).toBeNull(); // the cookie itself still follows browser rules
  });
});

describe("7 · tokens the app keeps in localStorage are read at replay", () => {
  test("a bearer header mirroring a localStorage item follows a new login", async () => {
    const lsState = (token: string) => ({ cookies: [], origins: [{ origin, localStorage: [{ name: "auth_token", value: token }] }] });
    const { recipes, vaultValues } = headerRecipes([ex({ method: "GET", url: origin + "/api/a", requestHeaders: { authorization: "Bearer LSTOKEN-old-123456" } })], lsState("LSTOKEN-old-123456"), "brevo", "k", []);
    expect(recipes.find((r) => r.name === "authorization")!.source).toEqual({ kind: "localStorage", origin, key: "auth_token", prefix: "Bearer " });
    expect(vaultValues).toEqual({});
    const b = privBinding({ method: "GET", auth: { type: "session", ref: "brevo:storageState", headers: recipes } });
    const vault = await Vault.open(join(tmp(), "v.enc"), randomBytes(32));
    const { init } = buildRequest(b, {}, { storageState: lsState("LSTOKEN-new-654321"), vault });
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer LSTOKEN-new-654321");
  });
});

describe("8 · writes with large responses can still be verified by id", () => {
  test("the created id is taken from the full response, not the cut text", async () => {
    const w = action({ id: "contacts.create", verb: "create", resource: "contacts" });
    const r = action({ id: "contacts.list", verb: "read", resource: "contacts" });
    const big = { id: 987, padding: "x".repeat(30_000) };
    const results = [okResult(JSON.stringify(big).slice(0, 20_000) + "…[truncated]", { truncated: true, rawBody: big }), okResult({ contacts: [{ id: 987 }] })];
    const { events } = await chat([w, r], [["contacts.create", { email: "a@example.com" }], ["contacts.list", {}]], { exec: async () => results.shift()! });
    expect(events.some((e) => e.type === "verified" && e.writeActionId === "contacts.create")).toBe(true);
  });
});

describe("9 · one page failing link collection does not end the crawl", () => {
  test("linksOn returns no links instead of throwing when the page navigated away", async () => {
    const page = { $$eval: async () => { throw new Error("Execution context was destroyed"); }, url: () => origin + "/x" };
    await expect(linksOn(page as any, origin)).resolves.toEqual([]);
  });
});

describe("10 · one chat runs one turn at a time", () => {
  test("a second message while a turn is running is refused with 409", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const client = { beta: { messages: { create: async () => { await gate; return msg("end_turn", [{ type: "text", text: "hi" }]); } } }, messages: {} } as unknown as LlmClient;
    const vault = await Vault.open(join(tmp(), "v.enc"), randomBytes(32));
    const store = new CatalogStore(tmp(), "brevo");
    const users = await UserStore.open(join(tmp(), "users.json"));
    const app = createApp({ vault, storeFor: () => store, client, anthropicConfigured: () => true, users });
    const H = { host: "127.0.0.1:5174", "content-type": "application/json", cookie: await signIn(app, users, "admin") };
    const post = (path: string, body: unknown) => app.request("http://127.0.0.1:5174" + path, { method: "POST", headers: H, body: JSON.stringify(body) });
    const { chatId } = await (await post("/api/chats", { product: "brevo" })).json();
    const first = await post(`/api/chats/${chatId}/messages`, { text: "a" });
    const second = await post(`/api/chats/${chatId}/messages`, { text: "b" });
    expect(second.status).toBe(409);
    release();
    await first.text();
    const third = await post(`/api/chats/${chatId}/messages`, { text: "c" });
    expect(third.status).toBe(200);
    await third.text();
  });
});

describe("11 · a failed vault write changes nothing", () => {
  test("when the file cannot be written, set() rejects and the old value stays", async () => {
    const dir = tmp();
    const sub = join(dir, "sub");
    const v = await Vault.open(join(sub, "v.enc"), randomBytes(32));
    await v.set("a", "one");
    rmSync(sub, { recursive: true, force: true });
    writeFileSync(sub, "not a folder");
    await expect(v.set("a", "two")).rejects.toThrow();
    expect(v.get("a")).toBe("one");
    await expect(v.delete("a")).rejects.toThrow();
    expect(v.get("a")).toBe("one");
  });
});
