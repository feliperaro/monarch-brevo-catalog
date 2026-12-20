import { test, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type AppDeps } from "../server/app";
import { Vault } from "../server/vault";
import { CatalogStore } from "../server/catalog/store";
import { ActivityLog } from "../server/activity";
import { getWorkspace } from "../server/workspace";
import { refs } from "../server/connect/session";
import { DiscoveryJob } from "../server/discovery/job";
import { action, fixtureActions } from "./fixtures/actions";

const mini = JSON.parse(readFileSync("tests/fixtures/openapi-mini.json", "utf8"));
const H = { host: "127.0.0.1:5174", "content-type": "application/json" };

let dir: string, app: ReturnType<typeof createApp>, activity: ActivityLog, store: CatalogStore, deps: AppDeps, script: unknown[];
const create = action({ id: "contacts.createContact", name: "Create a contact", verb: "create" });
const getInfo = action({ id: "contacts.getContactInfo", name: "Get a contact's details", verb: "read" });

let n = 0;
const toolUse = (name: string, input: unknown) => ({ id: `m${n}`, type: "message", role: "assistant", model: "m", stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", id: `tu${++n}`, name, input }] });
const endTurn = { id: "m", type: "message", role: "assistant", model: "m", stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: "done" }] };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "activity-"));
  const vault = await Vault.open(join(dir, "v.enc"), randomBytes(32));
  await vault.set(refs.apiKey("brevo"), "k-123456");
  store = new CatalogStore(join(dir, "catalog"), "brevo");
  await store.upsertActions([create, getInfo, ...fixtureActions.filter((a) => a.visibility !== "public")]);
  activity = await ActivityLog.open(join(dir, "activity.jsonl"));
  script = [];
  const client = { beta: { messages: { create: async () => { const r = script.shift(); if (!r) throw new Error("script exhausted"); return r; } } } } as any;
  deps = {
    vault, storeFor: () => store, client, anthropicConfigured: () => true, activity, workspaceFile: join(dir, "workspace.json"),
    fetch: (async () => Response.json({ id: 9, email: "mc-test-a@example.com" })) as typeof fetch,
    probe: async () => ({ product: "brevo", methods: [{ kind: "apiKey", header: "api-key", guidance: "g" }, { kind: "webSession", loginUrl: "https://login.brevo.com/", options: [], guidance: "s" }], specUrls: ["u"], specs: [mini] }),
  };
  app = createApp(deps);
});

const call = (method: string, path: string, cookie: string, body?: unknown) =>
  app.request("http://127.0.0.1:5174" + path, { method, headers: { ...H, cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

async function chatTurn(cookie: string, steps: unknown[]) {
  script.push(...steps);
  const { chatId } = await (await call("POST", "/api/chats", cookie, { product: "brevo" })).json() as { chatId: string };
  const res = await call("POST", `/api/chats/${chatId}/messages`, cookie, { text: "go" });
  await res.text();
  await activity.idle();
  return chatId;
}
const runSteps = (email = "mc-test-a@example.com") => [
  toolUse("search_catalog", { query: "contact" }),
  toolUse("execute_action", { action_id: "contacts.createContact", binding: "public", params: { email } }),
  toolUse("execute_action", { action_id: "contacts.getContactInfo", params: { email } }),
  endTurn,
];

test("a chat's run_action becomes an activity entry, and verified marks it", async () => {
  const cookie = "";
  const chatId = await chatTurn(cookie, runSteps());
  const list = activity.list();
  expect(list).toHaveLength(2); // search_catalog is not logged
  const w = list.find((e) => e.actionId === "contacts.createContact")!;
  expect(w).toMatchObject({ chatId, actionName: "Create a contact", binding: "public", ok: true, verified: true });
  expect(w.runId).toBeTruthy();
  expect(list.find((e) => e.actionId === "contacts.getContactInfo")).toMatchObject({ verified: false, ok: true });
  expect((await ActivityLog.open(join(dir, "activity.jsonl"))).list()).toEqual(list);
});

test("the activity file holds no params", async () => {
  const cookie = "";
  await chatTurn(cookie, runSteps());
  const text = readFileSync(join(dir, "activity.jsonl"), "utf8");
  expect(text).toContain("contacts.createContact");
  expect(text).not.toContain("mc-test-a");
});

test("Detect saves the workspace, and /api/workspace returns it", async () => {
  const admin = "";
  const agent = "";
  expect(await (await call("GET", "/api/workspace", agent)).json()).toEqual({ product: null });
  const dash = await (await call("GET", "/api/dashboard", agent)).json() as any;
  expect(dash.status).toBeNull();
  expect(dash.catalog).toBeNull();
  await call("POST", "/api/probe", admin, { url: "https://www.brevo.com" });
  expect(getWorkspace(join(dir, "workspace.json"))).toMatchObject({ product: "brevo", productUrl: "https://www.brevo.com" });
  expect(await (await call("GET", "/api/workspace", agent)).json()).toMatchObject({ product: "brevo", productUrl: "https://www.brevo.com" });
});

test("Detect saves the connection methods too, so Connect can show its cards again after a reload", async () => {
  const admin = "";
  const r = await (await call("POST", "/api/probe", admin, { url: "https://www.brevo.com" })).json() as any;
  expect(r.methods.length).toBeGreaterThan(0);
  expect((await (await call("GET", "/api/workspace", admin)).json() as any).methods).toEqual(r.methods);
});

test("a torn last line does not swallow the next entry", async () => {
  const file = join(dir, "torn.jsonl");
  const e = (runId: string) => ({ at: "t", userId: "u", username: "u", chatId: "c", actionId: "a", actionName: "A", ok: true, runId, verified: false });
  writeFileSync(file, JSON.stringify(e("one")) + "\n" + '{"at":"t","userId":"u","use');
  const log = await ActivityLog.open(file);
  await log.append(e("two"));
  expect((await ActivityLog.open(file)).list().map((x) => x.runId)).toEqual(["two", "one"]);
});

test("an activity write that never finishes does not hold the chat open", async () => {
  const hung = { append: () => new Promise<void>(() => {}), markVerified: () => new Promise<void>(() => {}), list: () => [] } as unknown as ActivityLog;
  app = createApp({ ...deps, activity: hung });
  const cookie = "";
  const { chatId } = await (await call("POST", "/api/chats", cookie, { product: "brevo" })).json() as { chatId: string };
  script.push(...runSteps());
  await (await call("POST", `/api/chats/${chatId}/messages`, cookie, { text: "go" })).text();
  script.push(endTurn);
  const second = await call("POST", `/api/chats/${chatId}/messages`, cookie, { text: "again" });
  expect(second.status).toBe(200);
  await second.text();
});

test("an unknown action_id is not written to the activity log", async () => {
  const cookie = "";
  await chatTurn(cookie, [toolUse("execute_action", { action_id: "mc-test-secret-text", params: {} }), endTurn]);
  const text = readFileSync(join(dir, "activity.jsonl"), "utf8");
  expect(text).not.toContain("mc-test-secret-text");
  expect(text).toContain("(unknown)");
  expect(activity.list()[0]).toMatchObject({ actionId: "(unknown)", actionName: "(unknown action)" });
});


test("when the chat stream ends, the dashboard already has the turn's actions and their verified mark", async () => {
  script.push(...runSteps());
  // Slow disk: each activity write takes 30ms; the panel refreshes right after the stream ends, with no idle() in between.
  const slow = { ...activity, append: async (e: any) => { await new Promise((r) => setTimeout(r, 30)); return activity.append(e); },
    markVerified: async (id: string) => { await new Promise((r) => setTimeout(r, 30)); return activity.markVerified(id); },
    list: () => activity.list(), idle: () => activity.idle() } as unknown as ActivityLog;
  app = createApp({ ...deps, activity: slow });
  const { chatId } = await (await call("POST", "/api/chats", "", { product: "brevo" })).json() as { chatId: string };
  const r = await call("POST", `/api/chats/${chatId}/messages`, "", { text: "go" });
  expect(r.status).toBe(200);
  await r.text();
  const d = await (await call("GET", "/api/dashboard", "")).json() as any;
  expect(d.activity.recent.find((e: any) => e.actionId === "contacts.createContact")).toMatchObject({ verified: true });
});

test("dashboard says discovered only after a run that ended done", async () => {
  const logFile = join(dir, "discovery-last-brevo.json");
  app = createApp({ ...deps, jobLogFile: () => logFile });
  await call("POST", "/api/probe", "", { url: "https://www.brevo.com" });
  const discovered = async () => ((await (await call("GET", "/api/dashboard", "")).json()) as any).discovered;
  expect(await discovered()).toBe(false);
  const log = (last: unknown) => writeFileSync(logFile, JSON.stringify({ jobId: "j", kind: "discovery", product: "brevo", startedAt: "t", finished: true,
    events: [{ type: "progress", phase: "public", done: 1, message: "m" }, last] }));
  log({ type: "error", message: "cancelled" });
  expect(await discovered()).toBe(false);
  log({ type: "done", counts: { public: 1, private: 1, both: 0, captures: 0 } });
  expect(await discovered()).toBe(true);
});

const fakeDiscovery = (queue: DiscoveryJob[]) => ({ start: () => queue.shift()!, record: async () => queue.shift()! }) as unknown as AppDeps["discovery"];
const done = { type: "done", counts: { public: 1, private: 1, both: 0, captures: 0 } } as const;

test("dashboard is discovered as soon as the run says done, before any log reaches disk", async () => {
  const job = new DiscoveryJob("brevo", "discovery");
  // A log path that cannot be written: only what the server holds in memory can answer.
  app = createApp({ ...deps, discovery: fakeDiscovery([job]), jobLogFile: () => join(dir, "workspace.json", "no.json") });
  await call("POST", "/api/probe", "", { url: "https://www.brevo.com" });
  await call("POST", "/api/discovery", "", { product: "brevo", productUrl: "https://www.brevo.com", mode: "full" });
  job.emit(done);
  expect(((await (await call("GET", "/api/dashboard", "")).json()) as any).discovered).toBe(true);
});

test("a later cancelled job does not uncheck a discovery that ended done, also after a restart", async () => {
  const first = new DiscoveryJob("brevo", "discovery"), second = new DiscoveryJob("brevo", "discovery");
  const d = { ...deps, discovery: fakeDiscovery([first, second]), jobLogFile: () => join(dir, "discovery-last-brevo.json") };
  app = createApp(d);
  await call("POST", "/api/probe", "", { url: "https://www.brevo.com" });
  await call("POST", "/api/discovery", "", { product: "brevo", productUrl: "https://www.brevo.com", mode: "full" });
  first.emit(done);
  await call("POST", "/api/discovery", "", { product: "brevo", productUrl: "https://www.brevo.com", mode: "full" });
  second.emit({ type: "error", message: "cancelled" });
  await new Promise((r) => setTimeout(r, 50));
  expect(((await (await call("GET", "/api/dashboard", "")).json()) as any).discovered).toBe(true);
  app = createApp({ ...d, discovery: fakeDiscovery([]) });
  expect(((await (await call("GET", "/api/dashboard", "")).json()) as any).discovered).toBe(true);
});

test("the dashboard counts declined actions and 404 read-backs apart from failures", async () => {
  const row = { at: "t", chatId: "c", actionId: "contacts.deleteContact", actionName: "Delete a contact", verified: false };
  await activity.append({ ...row, ok: false, declined: true });
  await activity.append({ ...row, actionId: "contacts.getContactInfo", actionName: "Get a contact's details", ok: false, runId: "read404" });
  await activity.markEvidence("read404");
  await activity.append({ ...row, ok: false });
  const d = ((await (await call("GET", "/api/dashboard", "")).json()) as any).activity;
  expect(d.failed).toBe(1);
  expect(d.declined).toBe(1);
  expect(d.recent.find((e: any) => e.runId === "read404").evidence).toBe(true);
});

test("a 404 read-back counts as evidence in the real order: verified arrives before the read's row", async () => {
  const row = { at: "2026-12-20T00:00:00Z", chatId: "c", actionId: "contacts.getContactInfo", actionName: "Get a contact's details", verified: false };
  await activity.markEvidence("read404");
  await activity.append({ ...row, ok: false, runId: "read404" });
  await activity.append({ ...row, ok: false, runId: "other" });
  const byRun = Object.fromEntries(activity.list().map((e) => [e.runId, e]));
  expect(byRun.read404.evidence).toBe(true);
  expect(byRun.other.evidence).toBeUndefined();
  expect((await ActivityLog.open(join(dir, "activity.jsonl"))).list().find((e) => e.runId === "read404")!.evidence).toBe(true);
});
