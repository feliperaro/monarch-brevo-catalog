import { test, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, HOST, type AppDeps } from "../server/app";
import { Vault } from "../server/vault";
import { CatalogStore } from "../server/catalog/store";
import { DiscoveryJob } from "../server/discovery/job";

const mini = JSON.parse(readFileSync("tests/fixtures/openapi-mini.json", "utf8"));
const KEY = "xkeysib-0123456789abcdef0123456789abcdef-XYZ";

let deps: AppDeps, vault: Vault, store: CatalogStore, app: ReturnType<typeof createApp>, cookie: string, fetchCalls: string[], fetchStatus: number;
beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), "api-"));
  vault = await Vault.open(join(dir, "v.enc"), randomBytes(32));
  store = new CatalogStore(join(dir, "catalog"), "brevo");
  fetchCalls = []; fetchStatus = 200;
  const job = new DiscoveryJob("brevo", "discovery");
  job.emit({ type: "phase", phase: "public" });
  job.emit({ type: "progress", phase: "public", done: 5, message: "5 operations" });
  deps = {
    vault, storeFor: () => store, client: null, anthropicConfigured: () => false,
    fetch: (async (u: string | URL) => { fetchCalls.push(String(u)); return Response.json({ lists: [] }, { status: fetchStatus }); }) as typeof fetch,
    probe: async () => ({ product: "brevo", methods: [{ kind: "apiKey", header: "api-key", guidance: "g" }], specUrls: ["u"], specs: [mini] }),
    discovery: {
      start: () => { setTimeout(() => job.emit({ type: "done", counts: { public: 5, private: 0, both: 0, captures: 0 } }), 30); return job; },
      record: async () => { throw new Error("unused"); },
    },
  };
  app = createApp(deps);
  cookie = "";
});

const depsWith = (f: (url: string) => Response): AppDeps => ({ ...deps, fetch: (async (u: string | URL) => f(String(u))) as typeof fetch });
/** A new app has its own sessions: sign in again. */
async function useApp(d: AppDeps) { app = createApp(d); cookie = ""; }
const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });

test("probe returns methods and ingests public actions without an LLM", async () => {
  const r = await post("/api/probe", { url: "https://www.brevo.com" });
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ product: "brevo", methods: [{ kind: "apiKey" }], publicActions: 5 });
  expect((await store.load()).actions).toHaveLength(5);
});

test("saving an API key validates it with a public read, stores it, never echoes it", async () => {
  await post("/api/probe", { url: "https://www.brevo.com" });
  const r = await post("/api/connect/apikey", { product: "brevo", apiKey: KEY });
  const text = await r.text();
  expect(r.status).toBe(200);
  expect(text).not.toContain(KEY);
  expect(JSON.parse(text)).toMatchObject({ ok: true, validatedWith: "contacts.getLists" });
  expect(fetchCalls[0]).toBe("https://api.brevo.com/v3/contacts/lists");
  expect(vault.get("brevo:apiKey")).toBe(KEY);
});

test("a rejected API key is not stored and the error is explained", async () => {
  await post("/api/probe", { url: "https://www.brevo.com" });
  fetchStatus = 401;
  const r = await post("/api/connect/apikey", { product: "brevo", apiKey: KEY });
  expect(r.status).toBe(400);
  const j = await r.json();
  expect(j.error).toMatch(/API key was rejected/);
  expect(vault.get("brevo:apiKey")).toBeUndefined();
});

test("status never contains vault values", async () => {
  await vault.set("brevo:apiKey", KEY);
  await vault.set("brevo:storageState", JSON.stringify({ cookies: [{ name: "sid", value: "SESSIONSECRET" }], origins: [] }));
  await vault.set("brevo:appOrigin", "https://app.brevo.com");
  const text = await (await app.request("/api/status/brevo", { headers: { cookie } })).text();
  expect(JSON.parse(text)).toMatchObject({ apiKey: true, session: { connected: true, appOrigin: "https://app.brevo.com", alive: null }, anthropic: false, viewerUrl: null });
  expect(text).not.toContain(KEY);
  expect(text).not.toContain("SESSIONSECRET");
});

test("discovery SSE stream replays past events, then live ones, then closes", async () => {
  const { jobId } = await (await post("/api/discovery", { product: "brevo", productUrl: "https://www.brevo.com", mode: "publicOnly" })).json();
  const r = await app.request(`/api/discovery/${jobId}/events`, { headers: { cookie } });
  expect(r.headers.get("content-type")).toMatch(/text\/event-stream/);
  const body = await r.text();
  const datas = body.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)));
  expect(datas.map((d) => d.type)).toEqual(["phase", "progress", "done"]);
});

test("chat endpoints refuse clearly when Anthropic is not configured", async () => {
  const { chatId } = await (await post("/api/chats", { product: "brevo" })).json();
  const r = await post(`/api/chats/${chatId}/messages`, { text: "hi" });
  expect(r.status).toBe(400);
  expect((await r.json()).error).toMatch(/ANTHROPIC_API_KEY|ant auth login/);
});

test("unknown capture/replay/job ids are 404s", async () => {
  expect((await app.request("/api/captures/brevo/nope", { headers: { cookie } })).status).toBe(404);
  expect((await app.request("/api/replays/brevo/nope", { headers: { cookie } })).status).toBe(404);
  expect((await app.request("/api/discovery/nope/events", { headers: { cookie } })).status).toBe(404);
});

test("server binds to loopback only", () => expect(HOST).toBe("127.0.0.1"));

test("POST /api/explore requires consent", async () => {
  const r = await post("/api/explore", { product: "brevo" });
  expect(r.status).toBe(400);
  expect((await r.json()).error).toMatch(/consent/i);
});

test("status carries viewerUrl from VIEWER_URL, null without it", async () => {
  const prev = process.env.VIEWER_URL;
  try {
    delete process.env.VIEWER_URL;
    expect((await (await app.request("/api/status/brevo", { headers: { host: "127.0.0.1:5174", cookie } })).json()).viewerUrl).toBeNull();
    process.env.VIEWER_URL = "http://127.0.0.1:6080/vnc.html";
    expect((await (await app.request("/api/status/brevo", { headers: { host: "127.0.0.1:5174", cookie } })).json()).viewerUrl).toBe("http://127.0.0.1:6080/vnc.html");
  } finally { if (prev === undefined) delete process.env.VIEWER_URL; else process.env.VIEWER_URL = prev; }
});

test("Host check still refuses a foreign Host when bound to 0.0.0.0", async () => {
  expect((await app.request("/api/status/brevo", { headers: { host: "evil.test" } })).status).toBe(403);
});

test("on Bedrock, the model counts as configured when AWS_REGION is set", async () => {
  const { anthropicConfigured } = await import("../server/app");
  expect(anthropicConfigured({ CLAUDE_PROVIDER: "bedrock", AWS_REGION: "us-east-1" })).toBe(true);
  expect(anthropicConfigured({ CLAUDE_PROVIDER: "bedrock", ANTHROPIC_API_KEY: "x" })).toBe(false);
});

/** A plan-gated read sorts first (GET /feeds on Brevo answers 403 "Enterprise plan only" to a valid key). */
async function withPlanGatedRead() {
  await post("/api/probe", { url: "https://www.brevo.com" });
  const lists = (await store.load()).actions.find((a) => a.id === "contacts.getLists")!;
  const gated = structuredClone(lists);
  gated.id = "externalFeeds.getAllExternalFeeds";
  gated.bindings = gated.bindings.map((b) => ({ ...b, pathTemplate: "/feeds" }));
  await store.upsertActions([gated]);
}

test("a 403 on a plan-gated read does not reject a valid key: the next read validates it", async () => {
  await withPlanGatedRead();
  const statuses = [403, 200];
  await useApp(depsWith((u) => Response.json({ message: "only available to customers with an Enterprise plan" }, { status: statuses.shift() ?? 200 })));
  const r = await post("/api/connect/apikey", { product: "brevo", apiKey: KEY });
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ ok: true, validatedWith: "contacts.getLists" });
  expect(vault.get("brevo:apiKey")).toBe(KEY);
});

test("a 401 rejects the key at once, and 403 on every read rejects it too", async () => {
  await withPlanGatedRead();
  let calls = 0;
  await useApp(depsWith(() => { calls++; return Response.json({ message: "Key not found" }, { status: 401 }); }));
  expect((await post("/api/connect/apikey", { product: "brevo", apiKey: KEY })).status).toBe(400);
  expect(calls).toBe(1);
  expect(vault.get("brevo:apiKey")).toBeUndefined();
  await useApp(depsWith(() => Response.json({ message: "forbidden" }, { status: 403 })));
  const r = await post("/api/connect/apikey", { product: "brevo", apiKey: KEY });
  expect(r.status).toBe(400);
  expect((await r.json()).error).toMatch(/API key was rejected \(403\)/);
  expect(vault.get("brevo:apiKey")).toBeUndefined();
});

// Final review (submission) I1: the first save on an IP-blocked account names the address to approve.
test("saving a key from a blocked IP rejects it and names this machine's address to approve", async () => {
  await withPlanGatedRead();
  await useApp(depsWith(() => Response.json({ code: "unauthorized", message: "We have detected you are using an unrecognised IP address 2804:7f0::1. If you performed this action make sure to add the new IP address in this link: https://app.brevo.com/security/authorised_ips" }, { status: 401 })));
  const r = await post("/api/connect/apikey", { product: "brevo", apiKey: KEY });
  expect(r.status).toBe(400);
  const body = await r.json();
  expect(body.error).toMatch(/^Blocked: unrecognised IP address\./);
  expect(body.error).toContain("This machine's IP: 2804:7f0::1.");
  expect(body.ip).toBe("2804:7f0::1");
  expect(vault.get("brevo:apiKey")).toBeUndefined();
});

test("status tests the saved web session against the app: a 403 shows it as not alive", async () => {
  const { action } = await import("./fixtures/actions");
  const { privBinding } = await import("./fixtures/actions");
  await store.upsertActions([action({ id: "lists.privRead", visibility: "private", verb: "read",
    bindings: [privBinding({ method: "GET", pathTemplate: "/api/lists", inputSchema: { type: "object", properties: {} }, params: [], bodyTemplate: undefined })] })]);
  await vault.set("brevo:storageState", JSON.stringify({ cookies: [], origins: [] }));
  await useApp(depsWith(() => Response.json({ error: "auth_required" }, { status: 403 })));
  const s = await (await app.request("/api/status/brevo", { headers: { cookie } })).json();
  expect(s.session).toMatchObject({ connected: true, alive: false });
  await useApp(depsWith(() => Response.json({ lists: [] })));
  expect((await (await app.request("/api/status/brevo", { headers: { cookie } })).json()).session).toMatchObject({ connected: true, alive: true });
});

test("the last discovery's log is kept on disk and served after a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "joblog-api-"));
  await useApp({ ...deps, jobLogFile: (p: string) => join(dir, `discovery-last-${p}.json`) });
  const { jobId } = await (await post("/api/discovery", { product: "brevo", productUrl: "https://www.brevo.com", mode: "publicOnly" })).json();
  await new Promise((r) => setTimeout(r, 80));
  await useApp({ ...deps, jobLogFile: (p: string) => join(dir, `discovery-last-${p}.json`) });
  const last = await (await app.request("/api/discovery/last/brevo", { headers: { cookie } })).json();
  expect(last).toMatchObject({ jobId, product: "brevo", finished: true });
  expect(last.events.some((e: any) => e.type === "done")).toBe(true);
  const none = await (await app.request("/api/discovery/last/other", { headers: { cookie } })).json();
  expect(none).toEqual({ events: [] });
});

test("status tests the saved API key: an unrecognised IP comes back with the address to approve", async () => {
  const { action, pubBinding } = await import("./fixtures/actions");
  await store.upsertActions([action({ id: "account.getAccount", verb: "read", bindings: [pubBinding({ method: "GET", pathTemplate: "/account", inputSchema: { type: "object", properties: {} }, params: [] })] })]);
  await vault.set("brevo:apiKey", KEY);
  await useApp(depsWith(() => Response.json({ code: "unauthorized", message: "We have detected you are using an unrecognised IP address 2804:7f0::1. If you performed this action make sure to add the new IP address in this link: https://app.brevo.com/security/authorised_ips" }, { status: 401 })));
  const s = await (await app.request("/api/status/brevo", { headers: { cookie } })).json();
  expect(s.apiKey).toBe(true);
  expect(s.apiKeyCheck).toMatchObject({ ok: false, ip: "2804:7f0::1" });
  expect(JSON.stringify(s)).not.toContain(KEY);
});

test("status?recheck=1 tests the API key again at once (after approving the IP in Brevo)", async () => {
  const { action, pubBinding } = await import("./fixtures/actions");
  await store.upsertActions([action({ id: "account.getAccount", verb: "read", bindings: [pubBinding({ method: "GET", pathTemplate: "/account", inputSchema: { type: "object", properties: {} }, params: [] })] })]);
  await vault.set("brevo:apiKey", KEY);
  let blocked = true;
  await useApp(depsWith(() => blocked ? Response.json({ message: "unrecognised IP address 2804:7f0::1" }, { status: 401 }) : Response.json({ email: "x@example.com" })));
  expect((await (await app.request("/api/status/brevo", { headers: { cookie } })).json()).apiKeyCheck.ok).toBe(false);
  blocked = false;
  expect((await (await app.request("/api/status/brevo", { headers: { cookie } })).json()).apiKeyCheck.ok).toBe(false); // cached
  expect((await (await app.request("/api/status/brevo?recheck=1", { headers: { cookie } })).json()).apiKeyCheck.ok).toBe(true);
});

test("discovery without a model key: full and publicOnly start; only the signed-in crawl needs the model", async () => {
  const full = await post("/api/discovery", { product: "brevo", productUrl: "https://www.brevo.com", mode: "full" });
  expect(full.status).toBe(200);
  expect((await full.json()).jobId).toBeTruthy();
  expect((await post("/api/discovery", { product: "brevo", productUrl: "https://www.brevo.com", mode: "crawl" })).status).toBe(400);
});
