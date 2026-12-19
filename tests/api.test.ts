import { test, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, HOST } from "../server/app";
import { Vault } from "../server/vault";
import { CatalogStore } from "../server/catalog/store";
import { DiscoveryJob } from "../server/discovery/job";
import { UserStore } from "../server/auth/users";
import { signIn } from "./helpers/session";

const mini = JSON.parse(readFileSync("tests/fixtures/openapi-mini.json", "utf8"));
const KEY = "xkeysib-0123456789abcdef0123456789abcdef-XYZ";

let vault: Vault, store: CatalogStore, app: ReturnType<typeof createApp>, cookie: string, fetchCalls: string[], fetchStatus: number;
beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), "api-"));
  vault = await Vault.open(join(dir, "v.enc"), randomBytes(32));
  store = new CatalogStore(join(dir, "catalog"), "brevo");
  fetchCalls = []; fetchStatus = 200;
  const job = new DiscoveryJob("brevo", "discovery");
  job.emit({ type: "phase", phase: "public" });
  job.emit({ type: "progress", phase: "public", done: 5, message: "5 operations" });
  const users = await UserStore.open(join(dir, "users.json"));
  app = createApp({
    vault, storeFor: () => store, client: null, anthropicConfigured: () => false, users,
    fetch: (async (u: string | URL) => { fetchCalls.push(String(u)); return Response.json({ lists: [] }, { status: fetchStatus }); }) as typeof fetch,
    probe: async () => ({ product: "brevo", methods: [{ kind: "apiKey", header: "api-key", guidance: "g" }], specUrls: ["u"], specs: [mini] }),
    discovery: {
      start: () => { setTimeout(() => job.emit({ type: "done", counts: { public: 5, private: 0, both: 0, captures: 0 } }), 30); return job; },
      record: async () => { throw new Error("unused"); },
    },
  });
  cookie = await signIn(app, users, "admin");
});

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
  expect(JSON.parse(text)).toEqual({ apiKey: true, session: { connected: true, appOrigin: "https://app.brevo.com" }, anthropic: false, viewerUrl: null });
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

test("on Bedrock, Claude counts as configured when AWS_REGION is set", async () => {
  const { anthropicConfigured } = await import("../server/app");
  expect(anthropicConfigured({ CLAUDE_PROVIDER: "bedrock", AWS_REGION: "us-east-1" })).toBe(true);
  expect(anthropicConfigured({ CLAUDE_PROVIDER: "bedrock", ANTHROPIC_API_KEY: "x" })).toBe(false);
});
