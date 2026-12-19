/** Regression tests for the PR #1 review findings (one describe per finding). */
import { describe, test, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Vault } from "../server/vault";
import { CatalogStore } from "../server/catalog/store";
import { CatalogIndex } from "../server/catalog/search";
import { clusterExchanges, templatizePath, type RawExchange } from "../server/discovery/normalize";
import { bodySecretRecipes, headerRecipes } from "../server/discovery/authRecipe";
import { clusterToAction, type Label } from "../server/discovery/label";
import { startDiscovery, type DiscoveryJob } from "../server/discovery/job";
import { buildRequest, executeAction, type ExecResult } from "../server/exec/executor";
import { isVerifiedBy } from "../server/agent/verify";
import { newChat, runAgentTurn, type AgentDeps } from "../server/agent/loop";
import { createApp } from "../server/app";
import type { LlmClient } from "../server/llm";
import { UserStore } from "../server/auth/users";
import { signIn } from "./helpers/session";
import type { Action } from "../server/catalog/schema";
import { action, privBinding, pubBinding } from "./fixtures/actions";
import { storageState } from "./fixtures/exchanges";

const tmp = () => mkdtempSync(join(tmpdir(), "pr1-"));
const origin = "https://app.brevo.com";
const ex = (o: Partial<RawExchange> & Pick<RawExchange, "method" | "url">): RawExchange => ({
  at: "2026-12-17T00:00:00Z", pageUrl: origin + "/segments", status: 200, resourceType: "fetch",
  requestHeaders: { accept: "application/json", "content-type": "application/json" }, responseHeaders: { "content-type": "application/json" }, responseBody: '{"id":44}', ...o,
});
const lbl = (over: Partial<Label> = {}): Label => ({ isBusinessAction: true, id: "segments.create", name: "Create a segment", description: "d", resource: "segments", verb: "create", sameAsOperationId: null,
  params: [{ name: "name", in: "body", pointer: "/name", description: "", required: true }], ...over });
const labeller = (answers: (Label | Error)[]) => ({
  beta: { messages: { create: async () => { throw new Error("unused"); } } },
  messages: { parse: async () => { const a = answers.shift() ?? { ...lbl(), isBusinessAction: false }; if (a instanceof Error) throw a; return { stop_reason: "end_turn", parsed_output: a }; } },
}) as unknown as LlmClient;
const finished = (job: DiscoveryJob) => new Promise<void>((r) => { if (job.finished) r(); job.subscribe((e) => { if (e.type === "done" || e.type === "error") r(); }); });
const run = (deps: any) => { const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "full" }, deps); return finished(job).then(() => job); };

async function discoveryDeps(exchanges: RawExchange[], answers: (Label | Error)[], ss: unknown = storageState) {
  const dir = tmp();
  const vault = await Vault.open(join(dir, "v.enc"), randomBytes(32));
  await vault.set("brevo:storageState", JSON.stringify(ss));
  await vault.set("brevo:appOrigin", origin);
  const store = new CatalogStore(join(dir, "catalog"), "brevo");
  return { dir, vault, store, deps: { vault, store, client: labeller(answers), findSpecs: async () => null, crawlFn: async (o: any) => exchanges.forEach(o.onExchange) } };
}

const msg = (stop: string, content: unknown[]) => ({ id: "m", type: "message", role: "assistant", model: "m", stop_reason: stop, usage: {}, content });
/** A model that calls execute_action once with these params, then ends its turn. */
function oneCall(actionId: string, params: unknown) {
  const calls: any[] = [];
  const responses = [msg("tool_use", [{ type: "tool_use", id: "t1", name: "execute_action", input: { action_id: actionId, params } }]), msg("end_turn", [{ type: "text", text: "ok" }])];
  const client = { beta: { messages: { create: async (p: any) => { calls.push(structuredClone(p)); return responses.shift(); } } }, messages: {} } as unknown as LlmClient;
  return { client, calls };
}
async function chatOnce(a: Action, params: unknown, exec: AgentDeps["exec"], extra: Partial<AgentDeps> = {}) {
  const store = new CatalogStore(tmp(), "brevo");
  await store.upsertActions([a]);
  const { client, calls } = oneCall(a.id, params);
  await runAgentTurn(newChat("brevo"), "go", { client, store, index: new CatalogIndex([a]), emit: () => {}, approve: async () => true, exec, ...extra });
  return { store, calls };
}
const okResult = (body: unknown): ExecResult => ({ ok: true, status: 200, binding: "public", request: { method: "GET", url: "https://api.brevo.com/v3/x", headers: {} }, body, truncated: false });

describe("A · two endpoints given the same id stay two actions", () => {
  test("same label id from two endpoints keeps both private bindings", async () => {
    const { store, deps } = await discoveryDeps(
      [ex({ method: "GET", url: origin + "/api/lists" }), ex({ method: "GET", url: origin + "/api/folders" })],
      [lbl({ id: "lists.list", verb: "read", params: [] }), lbl({ id: "lists.list", verb: "read", params: [] })],
    );
    await run(deps);
    const paths = (await store.load()).actions.map((a) => a.bindings.find((b) => b.kind === "private")!.pathTemplate).sort();
    expect(paths).toEqual(["/api/folders", "/api/lists"]);
  });
  test("a public action already bound to another endpoint keeps that binding", async () => {
    const { store, deps } = await discoveryDeps([ex({ method: "GET", url: origin + "/api/folders" })], [lbl({ id: "lists.getLists", verb: "read", params: [], sameAsOperationId: "getLists" })]);
    await store.upsertActions([action({ id: "lists.getLists", verb: "read", visibility: "both", bindings: [
      pubBinding({ method: "GET", pathTemplate: "/contacts/lists", source: { type: "openapi", operationId: "getLists" } }),
      privBinding({ method: "GET", pathTemplate: "/api/lists", captureKey: `GET ${origin}/api/lists` }),
    ] })]);
    await run(deps);
    const acts = (await store.load()).actions;
    expect(acts.find((a) => a.id === "lists.getLists")!.bindings.find((b) => b.kind === "private")!.pathTemplate).toBe("/api/lists");
    expect(acts.some((a) => a.bindings.some((b) => b.kind === "private" && b.pathTemplate === "/api/folders"))).toBe(true);
  });
});

describe("B · an id only verifies a read of the same resource, and only under id keys", () => {
  test("a list that happens to contain id 3 does not verify a new contact 3", () => {
    expect(isVerifiedBy({ params: { name: "draft" }, responseBody: { id: 3 }, resource: "contacts" }, { body: { lists: [{ id: 3, name: "x" }] }, resource: "lists" })).toBe(false);
    expect(isVerifiedBy({ params: { name: "draft" }, responseBody: { id: 3 }, resource: "contacts" }, { body: { contacts: [{ id: 3 }] }, resource: "contacts" })).toBe(true);
  });
  test("keys like 'paid' are not ids", () => {
    expect(isVerifiedBy({ params: {}, responseBody: { paid: 12 }, resource: "orders" }, { body: { paid: 12 }, resource: "orders" })).toBe(false);
  });
});

describe("C · badly encoded values do not crash discovery", () => {
  const badSs = { cookies: [{ name: "pref", value: "caf%E9", domain: ".brevo.com", path: "/", expires: -1, httpOnly: false, secure: true, sameSite: "Lax" as const }], origins: [] };
  test("header and body recipes, and path templates, tolerate malformed percent-encoding", () => {
    expect(() => headerRecipes([ex({ method: "GET", url: origin + "/api/x", requestHeaders: { "x-thing": "abcdefgh" } })], badSs, "brevo", "k", [])).not.toThrow();
    expect(() => bodySecretRecipes({ token: "abcdefgh" }, badSs, "brevo", "k", [])).not.toThrow();
    expect(templatizePath("/api/caf%E9/123")).toBe("/api/caf%E9/{id}");
  });
  test("a whole discovery run with such a cookie finishes", async () => {
    const { deps } = await discoveryDeps([ex({ method: "GET", url: origin + "/api/x", requestHeaders: { "x-thing": "abcdefgh" } })], [lbl({ verb: "read", params: [] })], badSs);
    expect((await run(deps)).events.at(-1)!.type).toBe("done");
  });
});

describe("D · replay files are scrubbed with the session's real secrets", () => {
  test("a cookie value echoed in params or response is redacted", async () => {
    const vault = await Vault.open(join(tmp(), "v.enc"), randomBytes(32));
    await vault.set("brevo:storageState", JSON.stringify({ cookies: [{ name: "uid", value: "COOKIEVALUE-0123456789" }], origins: [] }));
    const a = action({ id: "r", verb: "read" });
    const { store } = await chatOnce(a, { q: "COOKIEVALUE-0123456789" }, async () => okResult({ note: "COOKIEVALUE-0123456789" }), { secrets: () => vault.values() });
    const raw = JSON.stringify(await store.listReplays());
    expect(raw).toContain("[REDACTED]");
    expect(raw).not.toContain("COOKIEVALUE-0123456789");
  });
});

describe("E · large responses keep key-based redaction", () => {
  test("a token field in a body over the size limit is redacted in the replay file", async () => {
    const vault = await Vault.open(join(tmp(), "v.enc"), randomBytes(32));
    await vault.set("brevo:apiKey", "xkeysib-" + "a".repeat(64));
    const a = action({ id: "g", verb: "read", bindings: [pubBinding({ method: "GET", pathTemplate: "/account", inputSchema: { type: "object", properties: {} }, params: [] })] });
    const big = { token: "plain-token-value-zz", items: Array.from({ length: 3000 }, () => "xxxxxxxxxx") };
    const fetchFn = (async () => Response.json(big)) as typeof fetch;
    const { store } = await chatOnce(a, {}, (x, p) => executeAction(x, p, { vault, product: "brevo", fetch: fetchFn }));
    const raw = JSON.stringify(await store.listReplays());
    expect(raw).not.toContain("plain-token-value-zz");
    // Replays now store the shape of the answer (Task 2 of the explorer plan): small, so no longer cut.
    expect((await store.listReplays())[0].response.body).toEqual({ token: "<string>", items: ["<string>"] });
  });
});

describe("F · calls that never reached the product are not replays", () => {
  test("a VALIDATION error leaves the action untested", async () => {
    const a = action({ id: "v", verb: "create" });
    const bad: ExecResult = { ok: false, status: 0, binding: "public", request: { method: "POST", url: "u", headers: {} }, body: null, truncated: false, error: { code: "VALIDATION", message: "missing required param" } };
    const { store, calls } = await chatOnce(a, {}, async () => bad);
    expect((await store.load()).actions[0].replay).toMatchObject({ status: "untested", runs: [] });
    expect(await store.listReplays()).toEqual([]);
    expect(calls[1].messages.at(-1).content[0]).toMatchObject({ type: "tool_result", is_error: true });
  });
  test("NOT_CONNECTED is not a replay either", async () => {
    const a = action({ id: "n", verb: "read" });
    const bad: ExecResult = { ok: false, status: 0, binding: "public", request: { method: "GET", url: "u", headers: {} }, body: null, truncated: false, error: { code: "NOT_CONNECTED", message: "No API key saved." } };
    const { store } = await chatOnce(a, {}, async () => bad);
    expect((await store.load()).actions[0].replay.runs).toEqual([]);
  });
});

describe("G · labelling errors are not mistaken for 'not a business action'", () => {
  test("discovery fails with the API error when every labelling call fails", async () => {
    const { deps } = await discoveryDeps([ex({ method: "GET", url: origin + "/api/a" }), ex({ method: "GET", url: origin + "/api/b" })], [new Error("401 invalid x-api-key"), new Error("401 invalid x-api-key")]);
    const last = (await run(deps)).events.at(-1)!;
    expect(last.type).toBe("error");
    expect((last as any).message).toMatch(/401/);
  });
  test("a partial failure finishes with a warning that names the error", async () => {
    const { deps } = await discoveryDeps([ex({ method: "GET", url: origin + "/api/a" }), ex({ method: "GET", url: origin + "/api/b" })], [new Error("529 overloaded"), lbl({ id: "b.list", verb: "read", params: [] })]);
    const job = await run(deps);
    expect(job.events.at(-1)!.type).toBe("done");
    expect(job.events.some((e) => e.type === "log" && e.level === "warn" && /529/.test(e.message))).toBe(true);
  });
});

describe("H · secret headers are vaulted per endpoint", () => {
  test("two endpoints with different tokens in the same header keep separate vault entries", () => {
    const a = headerRecipes([ex({ method: "GET", url: origin + "/api/a", requestHeaders: { authorization: "Bearer AAAAAAAAAAAAAAAAAAAAAAAA" } })], storageState, "brevo", `GET ${origin}/api/a`, []);
    const b = headerRecipes([ex({ method: "GET", url: origin + "/api/b", requestHeaders: { authorization: "Bearer BBBBBBBBBBBBBBBBBBBBBBBB" } })], storageState, "brevo", `GET ${origin}/api/b`, []);
    const ref = (r: typeof a) => (r.recipes.find((x) => x.name === "authorization")!.source as { ref: string }).ref;
    expect(ref(a)).not.toBe(ref(b));
    expect(ref(a)).toMatch(/^brevo:sessionHeader:/);
    expect(a.vaultValues[ref(a)]).toBe("Bearer AAAAAAAAAAAAAAAAAAAAAAAA");
    expect(b.vaultValues[ref(b)]).toBe("Bearer BBBBBBBBBBBBBBBBBBBBBBBB");
  });
});

describe("I · catalog writes are atomic and locked across processes", () => {
  test("two stores on one folder (as two processes) keep every update, and reads never see a half file", async () => {
    const dir = tmp();
    const s1 = new CatalogStore(dir, "brevo");
    const s2 = new CatalogStore(dir, "brevo");
    await s1.upsertActions([action({ id: "a" })]);
    const writes = Array.from({ length: 20 }, (_, i) => (i % 2 ? s1 : s2).recordReplay("a", { runId: `r${i}`, at: "t", ok: true, freshAgent: true, verified: false }));
    const reads = Array.from({ length: 40 }, () => s1.load());
    await Promise.all([...writes, ...reads]);
    expect((await s1.load()).actions[0].replay.runs).toHaveLength(20);
    expect(readdirSync(dir).filter((f) => f !== "catalog.json")).toEqual([]);
  });
});

describe("J · a field captured as null accepts real values", () => {
  test("folderId: null in the capture does not make folderId unsettable", async () => {
    const [c] = clusterExchanges([ex({ method: "POST", url: origin + "/api/segments", requestBody: JSON.stringify({ name: "S", folderId: null }) })], origin);
    const a = clusterToAction(c, lbl({ params: [
      { name: "name", in: "body", pointer: "/name", description: "", required: true },
      { name: "folderId", in: "body", pointer: "/folderId", description: "", required: false },
    ] }), { product: "brevo", captureIds: [], recipes: [] });
    const vault = await Vault.open(join(tmp(), "v.enc"), randomBytes(32));
    await vault.set("brevo:storageState", JSON.stringify(storageState));
    const r = await executeAction(a, { name: "x", folderId: 7 }, { vault, product: "brevo", fetch: (async () => Response.json({})) as typeof fetch });
    expect(r.error?.code).not.toBe("VALIDATION");
  });
});

describe("K · captured constants that match session values are re-injected at replay, never stored", () => {
  test("body, query, path and header constants become recipes", async () => {
    const ss = { ...storageState, origins: [{ origin, localStorage: [{ name: "ws", value: "LS-VALUE-123" }] }] };
    const { dir, vault, store, deps } = await discoveryDeps([
      ex({ method: "POST", url: origin + "/api/segments?ctx=s3ss10n", requestBody: JSON.stringify({ name: "Seg", ref: "abc123xsrfvalue", owner: "felipe.real@gmail.com" }),
        requestHeaders: { accept: "application/json", "content-type": "application/json", "x-ws": "LS-VALUE-123" } }),
      ex({ method: "GET", url: origin + "/api/owners/felipe.real@gmail.com" }),
    ], [lbl(), lbl({ id: "owners.get", verb: "read", resource: "owners", params: [] })], ss);
    await run(deps);
    const raw = readFileSync(join(dir, "catalog", "catalog.json"), "utf8");
    for (const s of ["abc123xsrfvalue", "s3ss10n", "felipe.real@gmail.com", "LS-VALUE-123", "[REDACTED]", "user-1@example.com"]) expect(raw).not.toContain(s);
    const acts = (await store.load()).actions;
    const seg = acts.find((a) => a.id === "segments.create")!.bindings[0];
    const { url, init } = buildRequest(seg, { name: "New" }, { storageState: ss, vault });
    expect(JSON.parse(init.body as string)).toMatchObject({ name: "New", ref: "abc123xsrfvalue", owner: "felipe.real@gmail.com" });
    expect(url).toContain("ctx=s3ss10n");
    expect(new Headers(init.headers).get("x-ws")).toBe("LS-VALUE-123");
    const owner = acts.find((a) => a.id === "owners.get")!.bindings[0];
    expect(buildRequest(owner, {}, { storageState: ss, vault }).url).toBe(origin + "/api/owners/" + encodeURIComponent("felipe.real@gmail.com"));
  });
});

describe("L · switching tabs keeps pages mounted", () => {
  const props = { tab: "chat" as const, product: "brevo", productUrl: "https://x", setProductUrl: () => {}, setProduct: () => {}, status: null, refresh: async () => {}, workspaceLoaded: true };
  test("admin: every page renders at once, inactive ones hidden", async () => {
    (globalThis as any).localStorage = { getItem: () => null, setItem: () => {} };
    const { Pages } = await import("../web/src/App");
    const html = renderToStaticMarkup(createElement(Pages, { ...props, role: "admin" }));
    expect(html).toContain("Explore the catalog");
    expect(html).toContain("Run actions through chat");
    expect(html).toContain("Connect an account");
    expect(html).toContain("Users: coming next");
    // chat is active (not hidden); the catalog wrapper is hidden
    expect(html).toMatch(/<div hidden="">\s*<section>(?:(?!<\/section>).)*Explore the catalog/s);
    expect(html).not.toMatch(/<div hidden="">\s*<section[^>]*class="chat/);
  });
  test("agent: no Connect, Catalog or Users page", async () => {
    const { Pages } = await import("../web/src/App");
    const html = renderToStaticMarkup(createElement(Pages, { ...props, role: "agent" }));
    expect(html).toContain("Run actions through chat");
    expect(html).not.toContain("Connect an account");
    expect(html).not.toContain("Explore the catalog");
    expect(html).not.toContain("Users: coming next");
  });
});

describe("M · forgetting the web session removes every session-derived secret", () => {
  test("sessionHeader, sessionBody and sessionUrl entries go; the API key and other products stay", async () => {
    const vault = await Vault.open(join(tmp(), "v.enc"), randomBytes(32));
    for (const k of ["brevo:storageState", "brevo:appOrigin", "brevo:sessionHeader:x:abc", "brevo:sessionBody:123", "brevo:sessionUrl:456", "brevo:apiKey", "other:sessionHeader:y:1"]) await vault.set(k, "v-" + k);
    const store = new CatalogStore(tmp(), "brevo");
    const users = await UserStore.open(join(tmp(), "users.json"));
    const app = createApp({ vault, storeFor: () => store, client: null, anthropicConfigured: () => false, users });
    const cookie = await signIn(app, users, "admin");
    const res = await app.request("http://127.0.0.1:5174/api/connect/forget", { method: "POST", headers: { host: "127.0.0.1:5174", "content-type": "application/json", cookie }, body: JSON.stringify({ product: "brevo", what: "session" }) });
    expect(res.status).toBe(200);
    for (const k of ["brevo:storageState", "brevo:appOrigin", "brevo:sessionHeader:x:abc", "brevo:sessionBody:123", "brevo:sessionUrl:456"]) expect(vault.has(k)).toBe(false);
    expect(vault.has("brevo:apiKey")).toBe(true);
    expect(vault.has("other:sessionHeader:y:1")).toBe(true);
  });
});
