/** Regression tests for the final-review findings (one describe per finding). */
import { describe, test, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "../server/vault";
import { CatalogStore } from "../server/catalog/store";
import { expandSecrets, scanForSecrets } from "../server/catalog/redact";
import { clusterExchanges, type RawExchange } from "../server/discovery/normalize";
import { clusterToAction, type Label } from "../server/discovery/label";
import { startDiscovery, type DiscoveryJob } from "../server/discovery/job";
import { buildRequest, executeAction } from "../server/exec/executor";
import { isVerifiedBy } from "../server/agent/verify";
import { runAgentTurn, newChat, type AgentEvent } from "../server/agent/loop";
import { CatalogIndex } from "../server/catalog/search";
import { anthropicConfigured, createApp } from "../server/app";
import type { LlmClient } from "../server/llm";
import { UserStore } from "../server/auth/users";
import { signIn } from "./helpers/session";
import { action, privBinding, pubBinding } from "./fixtures/actions";
import { storageState } from "./fixtures/exchanges";

const tmp = () => mkdtempSync(join(tmpdir(), "rf-"));
const origin = "https://app.brevo.com";
const ex = (o: Partial<RawExchange> & Pick<RawExchange, "method" | "url">): RawExchange => ({
  at: "2026-12-17T00:00:00Z", pageUrl: origin + "/segments", status: 200, resourceType: "fetch",
  requestHeaders: { accept: "application/json", "content-type": "application/json" }, responseHeaders: { "content-type": "application/json" }, responseBody: '{"id":44}', ...o,
});
const lbl = (over: Partial<Label> = {}): Label => ({ isBusinessAction: true, id: "segments.create", name: "Create a segment", description: "d", resource: "segments", verb: "create", sameAsOperationId: null,
  params: [{ name: "name", in: "body", pointer: "/name", description: "", required: true }], ...over });
const fakeLabeller = (labels: Label[]) => ({
  beta: { messages: { create: async () => { throw new Error("unused"); } } },
  messages: { parse: async () => ({ stop_reason: "end_turn", parsed_output: labels.shift() ?? { ...lbl(), isBusinessAction: false } }) },
}) as unknown as LlmClient;
const finished = (job: DiscoveryJob) => new Promise<void>((r) => { if (job.finished) r(); job.subscribe((e) => { if (e.type === "done" || e.type === "error") r(); }); });

async function discoveryDeps(exchanges: RawExchange[], labels: Label[]) {
  const dir = tmp();
  const vault = await Vault.open(join(dir, "v.enc"), randomBytes(32));
  await vault.set("brevo:storageState", JSON.stringify(storageState));
  await vault.set("brevo:appOrigin", origin);
  const store = new CatalogStore(join(dir, "catalog"), "brevo");
  return { dir, vault, store, deps: { vault, store, client: fakeLabeller(labels), findSpecs: async () => null, crawlFn: async (o: any) => exchanges.forEach(o.onExchange) } };
}

describe("1 · captured body fields never reach catalog.json", () => {
  test("csrf token and real emails in the body become recipes; replay re-injects both", async () => {
    const body = JSON.stringify({ name: "Seg", owner: "felipe.real@gmail.com", meta: { csrfToken: "SECRETCSRF123456" } });
    const { dir, vault, store, deps } = await discoveryDeps([ex({ method: "POST", url: origin + "/api/segments", requestBody: body })], [lbl()]);
    const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "full" }, deps);
    await finished(job);
    const raw = readFileSync(join(dir, "catalog", "catalog.json"), "utf8");
    expect(raw).not.toContain("SECRETCSRF123456");
    expect(raw).not.toContain("felipe.real@gmail.com");
    const b = (await store.load()).actions.find((a) => a.id === "segments.create")!.bindings[0];
    expect(b.bodySecrets).toContainEqual({ pointer: "/meta/csrfToken", source: { kind: "vault", ref: expect.stringMatching(/^brevo:sessionBody:/) } });
    const { init } = buildRequest(b, { name: "New" }, { storageState, vault });
    expect(JSON.parse(init.body as string).meta.csrfToken).toBe("SECRETCSRF123456");
    expect(JSON.parse(init.body as string).owner).toBe("felipe.real@gmail.com");
  });
});

describe("2 · captured query constants are replayed", () => {
  test("queryTemplate keeps constants; mapped params override; sensitive keys are not stored", () => {
    const [c] = clusterExchanges([ex({ method: "GET", url: origin + "/api/segments?type=email&limit=50&token=zzz" })], origin);
    const a = clusterToAction(c, lbl({ verb: "read", params: [{ name: "limit", in: "query", pointer: "limit", description: "", required: false }] }), { product: "brevo", captureIds: [], recipes: [] });
    expect(a.bindings[0].queryTemplate).toEqual({ type: "email" });
    const { url } = buildRequest(a.bindings[0], { limit: 5 }, { storageState, vault: null as any });
    expect(url).toBe(origin + "/api/segments?type=email&limit=5");
  });
});

describe("3 · content type comes from the captured header", () => {
  test("form-urlencoded capture replays as form", () => {
    const [c] = clusterExchanges([ex({ method: "POST", url: origin + "/api/segments", requestBody: "name=Seg&listId=5", requestHeaders: { "content-type": "application/x-www-form-urlencoded" } })], origin);
    const a = clusterToAction(c, lbl(), { product: "brevo", captureIds: [], recipes: [] });
    expect(a.bindings[0].contentType).toBe("form");
    const { init } = buildRequest(a.bindings[0], { name: "New" }, { storageState, vault: null as any });
    expect(new Headers(init.headers).get("content-type")).toBe("application/x-www-form-urlencoded");
    expect(init.body).toBe("name=New&listId=5");
  });
  test("text bodies do not become a form template", () => {
    const [c] = clusterExchanges([ex({ method: "POST", url: origin + "/api/raw", requestBody: "plain text", requestHeaders: { "content-type": "text/plain" } })], origin);
    const a = clusterToAction(c, lbl({ params: [] }), { product: "brevo", captureIds: [], recipes: [] });
    expect(a.bindings[0].contentType).toBeUndefined();
    expect(() => buildRequest(a.bindings[0], {}, { storageState, vault: null as any })).not.toThrow();
  });
});

describe("4 · verification needs distinctive evidence", () => {
  test("enum-like values and other resources don't verify", () => {
    expect(isVerifiedBy({ params: { name: "Q4 promo", type: "classic" }, resource: "emailCampaigns" }, { body: { campaigns: [{ name: "Old", type: "classic" }] }, resource: "emailCampaigns" })).toBe(false);
    expect(isVerifiedBy({ params: { email: "eduardo@example.com" }, resource: "contacts" }, { body: { email: "eduardo@example.com" }, resource: "contacts" })).toBe(true);
    expect(isVerifiedBy({ params: { name: "mc-test-vip" }, resource: "segments" }, { body: [{ name: "mc-test-vip" }], resource: "segments" })).toBe(true);
    expect(isVerifiedBy({ params: { email: "eduardo@example.com" }, resource: "contacts" }, { body: { q: "eduardo@example.com" }, resource: "smtp" })).toBe(false);
  });
  test("an id returned by the write verifies a read of the same resource", () => {
    expect(isVerifiedBy({ params: { name: "draft" }, responseBody: { id: 9876 }, resource: "emailCampaigns" }, { body: { campaigns: [{ id: 9876 }] }, resource: "emailCampaigns" })).toBe(true);
  });
});

describe("5 · replay status per binding", () => {
  test("a public run of a 'both' action does not mark the private binding verified", async () => {
    const store = new CatalogStore(tmp(), "brevo");
    await store.upsertActions([action({ id: "a", visibility: "both", bindings: [pubBinding(), privBinding()] })]);
    await store.recordReplay("a", { runId: "1", at: "t", ok: true, freshAgent: true, verified: true, binding: "public" });
    const a = (await store.load()).actions[0];
    expect(a.replay.byBinding).toEqual({ public: "verified", private: "untested" });
  });
});

describe("6 · re-running discovery reuses private action ids", () => {
  test("same endpoint labelled differently twice stays one action", async () => {
    const e = ex({ method: "GET", url: origin + "/api/lists" });
    const { store, deps } = await discoveryDeps([e], [lbl({ id: "lists.list", verb: "read", params: [] }), lbl({ id: "lists.getAll", verb: "read", params: [] })]);
    await finished(startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "full" }, deps));
    await finished(startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "full" }, deps));
    const ids = (await store.load()).actions.map((a) => a.id);
    expect(ids).toEqual(["lists.list"]);
  });
});

describe("7 · chat history stays valid after tool errors and truncation", () => {
  const msg = (stop: string, content: unknown[]) => ({ id: "m", type: "message", role: "assistant", model: "m", stop_reason: stop, usage: {}, content });
  test("a throwing tool becomes an is_error tool_result", async () => {
    const calls: any[] = [];
    const responses = [msg("tool_use", [{ type: "tool_use", id: "t1", name: "execute_action", input: { action_id: "a", params: {} } }]), msg("end_turn", [{ type: "text", text: "ok" }])];
    const client = { beta: { messages: { create: async (p: any) => { calls.push(structuredClone(p)); return responses.shift(); } } }, messages: {} } as unknown as LlmClient;
    const store = new CatalogStore(tmp(), "brevo");
    const a = action({ id: "a", verb: "read" });
    await store.upsertActions([a]);
    await runAgentTurn(newChat("brevo"), "go", { client, store, index: new CatalogIndex([a]), emit: () => {}, approve: async () => true, exec: async () => { throw new Error("disk full"); } });
    expect(calls[1].messages.at(-1).content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1", is_error: true });
  });
  test("max_tokens with a dangling tool_use leaves no unpaired tool_use", async () => {
    const chat = newChat("brevo");
    const responses = [msg("max_tokens", [{ type: "tool_use", id: "t9", name: "search_catalog", input: {} }])];
    const client = { beta: { messages: { create: async () => responses.shift() } }, messages: {} } as unknown as LlmClient;
    const events: AgentEvent[] = [];
    await runAgentTurn(chat, "go", { client, store: new CatalogStore(tmp(), "brevo"), index: new CatalogIndex([]), emit: (e) => events.push(e), approve: async () => true, exec: async () => { throw new Error("x"); } });
    const last = chat.messages.at(-1) as any;
    expect(last.role).toBe("user");
    expect(last.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t9", is_error: true });
    expect(events.some((e) => e.type === "error")).toBe(true);
  });
});

describe("8 · ant auth login is detected where the SDK looks", () => {
  test("windows APPDATA, ANTHROPIC_CONFIG_DIR and XDG", () => {
    const d = tmp();
    const sub = (n: string) => { const p = join(d, n); require("node:fs").mkdirSync(p, { recursive: true }); return p; };
    sub("Anthropic");
    expect(anthropicConfigured({ APPDATA: d }, "win32")).toBe(true);
    expect(anthropicConfigured({ APPDATA: tmp() }, "win32")).toBe(false);
    expect(anthropicConfigured({ ANTHROPIC_CONFIG_DIR: sub("cfg") }, "linux")).toBe(true);
    sub("anthropic");
    expect(anthropicConfigured({ XDG_CONFIG_HOME: d }, "linux")).toBe(true);
    expect(anthropicConfigured({ ANTHROPIC_API_KEY: "k" }, "linux")).toBe(true);
  });
});

describe("9 · non-secret vault values and harmless cookies are not 'secrets'", () => {
  test("appOrigin is excluded from vault.values(); short neutral cookies are not expanded", async () => {
    const v = await Vault.open(join(tmp(), "v.enc"), randomBytes(32));
    await v.set("brevo:appOrigin", "https://app.brevo.com");
    await v.set("brevo:storageState", JSON.stringify({ cookies: [{ name: "locale", value: "en_US.UTF8" }, { name: "sid", value: "abcdef123" }, { name: "x", value: "a-very-long-cookie-value-123456" }], origins: [] }));
    const known = expandSecrets(v.values());
    expect(known).not.toContain("https://app.brevo.com");
    expect(known).not.toContain("en_US.UTF8");
    expect(known).toContain("abcdef123");
    expect(known).toContain("a-very-long-cookie-value-123456");
    expect(scanForSecrets('{"baseUrl":"https://app.brevo.com"}', known)).toEqual([]);
  });
});

describe("10 · vault writes are serialised", () => {
  test("concurrent sets all persist; corrupt file gives a clear error", async () => {
    const f = join(tmp(), "v.enc"); const key = randomBytes(32);
    const v = await Vault.open(f, key);
    await Promise.all(Array.from({ length: 20 }, (_, i) => v.set(`k${i}`, `value-${i}`)));
    const again = await Vault.open(f, key);
    expect(Array.from({ length: 20 }, (_, i) => again.get(`k${i}`))).toEqual(Array.from({ length: 20 }, (_, i) => `value-${i}`));
    writeFileSync(f, "{not json");
    await expect(Vault.open(f, key)).rejects.toThrow(/decrypt|corrupt/i);
  });
});

describe("11 · the local API rejects cross-site and rebinding requests", () => {
  let app: ReturnType<typeof createApp>, cookie: string;
  beforeEach(async () => {
    const vault = await Vault.open(join(tmp(), "v.enc"), randomBytes(32));
    const store = new CatalogStore(tmp(), "brevo");
    const users = await UserStore.open(join(tmp(), "users.json"));
    app = createApp({ vault, storeFor: () => store, client: null, anthropicConfigured: () => false, users });
    cookie = await signIn(app, users, "admin");
  });
  test("foreign Host, foreign Origin, non-JSON POST and bad product ids are refused", async () => {
    expect((await app.request("http://evil.test/api/status/brevo", { headers: { host: "evil.test" } })).status).toBe(403);
    expect((await app.request("http://127.0.0.1:5174/api/connect/forget", { method: "POST", headers: { host: "127.0.0.1:5174", origin: "https://evil.test", "content-type": "application/json" }, body: "{}" })).status).toBe(403);
    expect((await app.request("http://127.0.0.1:5174/api/connect/forget", { method: "POST", headers: { host: "127.0.0.1:5174", "content-type": "text/plain" }, body: '{"product":"brevo","what":"apiKey"}' })).status).toBe(415);
    expect((await app.request("http://127.0.0.1:5174/api/catalog/..%2F..%2Fetc", { headers: { host: "127.0.0.1:5174" } })).status).toBe(400);
    expect((await app.request("http://127.0.0.1:5174/api/status/brevo", { headers: { host: "127.0.0.1:5174", origin: "http://127.0.0.1:5173", cookie } })).status).toBe(200);
    expect((await app.request("http://localhost:5173/api/status/brevo", { headers: { host: "localhost:5173", cookie } })).status).toBe(200);
  });
});

describe("Re-graded minor → important: replay requests never keep cookie values", () => {
  test("a cookie-mirrored header with a neutral name is redacted in the replay request", async () => {
    const vault = await Vault.open(join(tmp(), "v.enc"), randomBytes(32));
    await vault.set("brevo:storageState", JSON.stringify({ cookies: [{ name: "uid", value: "COOKIEVALUE-0123456789", domain: ".brevo.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" }], origins: [] }));
    const b = privBinding({ auth: { type: "session", ref: "brevo:storageState", headers: [{ name: "x-sib-uid", source: { kind: "cookie", cookie: "uid" } }] } });
    const r = await executeAction(action({ id: "p", visibility: "private", bindings: [b] }), { email: "a@example.com" }, { vault, product: "brevo", fetch: (async () => Response.json({})) as typeof fetch });
    expect(JSON.stringify(r.request)).not.toContain("COOKIEVALUE-0123456789");
  });
});
