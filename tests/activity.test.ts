import { test, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type AppDeps } from "../server/app";
import { Vault } from "../server/vault";
import { CatalogStore } from "../server/catalog/store";
import { UserStore } from "../server/auth/users";
import { ActivityLog } from "../server/activity";
import { getWorkspace } from "../server/workspace";
import { refs } from "../server/connect/session";
import { signIn } from "./helpers/session";
import { action, fixtureActions } from "./fixtures/actions";

const mini = JSON.parse(readFileSync("tests/fixtures/openapi-mini.json", "utf8"));
const H = { host: "127.0.0.1:5174", "content-type": "application/json" };

let dir: string, app: ReturnType<typeof createApp>, users: UserStore, activity: ActivityLog, store: CatalogStore, deps: AppDeps, script: unknown[];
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
  users = await UserStore.open(join(dir, "users.json"));
  activity = await ActivityLog.open(join(dir, "activity.jsonl"));
  script = [];
  const client = { beta: { messages: { create: async () => { const r = script.shift(); if (!r) throw new Error("script exhausted"); return r; } } } } as any;
  deps = {
    vault, storeFor: () => store, client, anthropicConfigured: () => true, users, activity, workspaceFile: join(dir, "workspace.json"),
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
  const cookie = await signIn(app, users, "admin");
  const chatId = await chatTurn(cookie, runSteps());
  const list = activity.list();
  expect(list).toHaveLength(2); // search_catalog is not logged
  const w = list.find((e) => e.actionId === "contacts.createContact")!;
  expect(w).toMatchObject({ username: "test-admin", chatId, actionName: "Create a contact", binding: "public", ok: true, verified: true });
  expect(w.runId).toBeTruthy();
  expect(list.find((e) => e.actionId === "contacts.getContactInfo")).toMatchObject({ verified: false, ok: true });
  expect((await ActivityLog.open(join(dir, "activity.jsonl"))).list()).toEqual(list);
});

test("a role-blocked delete is recorded as blocked, not failed, and counted in neither", async () => {
  const del = action({ id: "contacts.deleteContact", name: "Delete a contact", verb: "delete" });
  await store.upsertActions([del]);
  const cookie = await signIn(app, users, "agent");
  await chatTurn(cookie, [toolUse("execute_action", { action_id: "contacts.deleteContact", params: { identifier: "x" } }), endTurn]);
  const [e] = activity.list();
  expect(e).toMatchObject({ actionId: "contacts.deleteContact", ok: false, blocked: true, verified: false });
  const d = await (await call("GET", "/api/dashboard", cookie)).json() as any;
  expect(d.activity).toMatchObject({ total: 1, verified: 0, failed: 0, blocked: 1 });
});

test("the activity file holds no params", async () => {
  const cookie = await signIn(app, users, "admin");
  await chatTurn(cookie, runSteps());
  const text = readFileSync(join(dir, "activity.jsonl"), "utf8");
  expect(text).toContain("contacts.createContact");
  expect(text).not.toContain("mc-test-a");
});

test("an agent's dashboard shows only their activity; an admin's shows everyone's plus users", async () => {
  const admin = await signIn(app, users, "admin");
  const agent = await signIn(app, users, "agent");
  await call("POST", "/api/probe", admin, { url: "https://www.brevo.com" });
  await chatTurn(admin, runSteps());
  await chatTurn(agent, [toolUse("execute_action", { action_id: "contacts.getContactInfo", params: { email: "mc-test-a@example.com" } }), endTurn]);
  await users.invite("pending-one", "agent");

  const a = await (await call("GET", "/api/dashboard", agent)).json() as any;
  expect(a.users).toBeUndefined();
  expect(a.activity).toMatchObject({ total: 1, verified: 0, failed: 0 });
  expect(a.activity.recent.every((e: any) => e.username === "test-agent")).toBe(true);
  expect(a.status).toMatchObject({ apiKey: true });
  expect(a.catalog.public + a.catalog.private + a.catalog.both).toBeGreaterThan(0);

  const d = await (await call("GET", "/api/dashboard", admin)).json() as any;
  expect(d.activity).toMatchObject({ total: 3, verified: 1, failed: 0 });
  expect(d.activity.recent).toHaveLength(3);
  expect(d.users).toEqual({ total: 3, agents: 2, pendingInvites: 1 });
});

test("Detect saves the workspace, and /api/workspace returns it to an agent", async () => {
  const admin = await signIn(app, users, "admin");
  const agent = await signIn(app, users, "agent");
  expect(await (await call("GET", "/api/workspace", agent)).json()).toEqual({ product: null });
  const dash = await (await call("GET", "/api/dashboard", agent)).json() as any;
  expect(dash.status).toBeNull();
  expect(dash.catalog).toBeNull();
  await call("POST", "/api/probe", admin, { url: "https://www.brevo.com" });
  expect(getWorkspace(join(dir, "workspace.json"))).toMatchObject({ product: "brevo", productUrl: "https://www.brevo.com" });
  expect(await (await call("GET", "/api/workspace", agent)).json()).toMatchObject({ product: "brevo", productUrl: "https://www.brevo.com" });
});

test("Detect saves the connection methods too, so Connect can show its cards again after a reload", async () => {
  const admin = await signIn(app, users, "admin");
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
  const cookie = await signIn(app, users, "admin");
  const { chatId } = await (await call("POST", "/api/chats", cookie, { product: "brevo" })).json() as { chatId: string };
  script.push(...runSteps());
  await (await call("POST", `/api/chats/${chatId}/messages`, cookie, { text: "go" })).text();
  script.push(endTurn);
  const second = await call("POST", `/api/chats/${chatId}/messages`, cookie, { text: "again" });
  expect(second.status).toBe(200);
  await second.text();
});

test("an agent's delete is refused by the role rule: nothing is sent and the tool error holds the refusal", async () => {
  const del = action({ id: "contacts.deleteContact", name: "Delete a contact", verb: "delete" });
  await store.upsertActions([del]);
  let fetched = 0, approvals = 0;
  const seen: any[] = [];
  const spy = { beta: { messages: { create: async (req: any) => { seen.push(req.messages); const r = script.shift(); if (!r) throw new Error("script exhausted"); return r; } } } } as any;
  app = createApp({ ...deps, client: spy, fetch: (async () => { fetched++; return Response.json({}); }) as typeof fetch });
  const cookie = await signIn(app, users, "agent");
  const { chatId } = await (await call("POST", "/api/chats", cookie, { product: "brevo" })).json() as { chatId: string };
  script.push(toolUse("execute_action", { action_id: "contacts.deleteContact", params: { identifier: "x" } }), endTurn);
  const res = await call("POST", `/api/chats/${chatId}/messages`, cookie, { text: "go" });
  const body = await res.text();
  expect(body).not.toContain("approval_required");
  expect(body).toContain("not by the product");
  expect(fetched).toBe(0);
  expect(approvals).toBe(0);
  expect(JSON.stringify(seen.at(-1))).toContain("Blocked by this app (not by the product): your role here is agent");
});

test("an unknown action_id is not written to the activity log", async () => {
  const cookie = await signIn(app, users, "admin");
  await chatTurn(cookie, [toolUse("execute_action", { action_id: "mc-test-secret-text", params: {} }), endTurn]);
  const text = readFileSync(join(dir, "activity.jsonl"), "utf8");
  expect(text).not.toContain("mc-test-secret-text");
  expect(text).toContain("(unknown)");
  expect(activity.list()[0]).toMatchObject({ actionId: "(unknown)", actionName: "(unknown action)" });
});

test("viewerUrl goes to admins only, in status and in the dashboard", async () => {
  const prev = process.env.VIEWER_URL;
  process.env.VIEWER_URL = "http://x/vnc?password=mc-test-pw";
  try {
    const admin = await signIn(app, users, "admin");
    const agent = await signIn(app, users, "agent");
    await call("POST", "/api/probe", admin, { url: "https://www.brevo.com" });
    expect((await (await call("GET", "/api/status/brevo", admin)).json() as any).viewerUrl).toBe("http://x/vnc?password=mc-test-pw");
    expect((await (await call("GET", "/api/status/brevo", agent)).json() as any).viewerUrl).toBeNull();
    expect((await (await call("GET", "/api/dashboard", admin)).json() as any).status.viewerUrl).toBe("http://x/vnc?password=mc-test-pw");
    expect((await (await call("GET", "/api/dashboard", agent)).json() as any).status.viewerUrl).toBeNull();
  } finally {
    if (prev === undefined) delete process.env.VIEWER_URL; else process.env.VIEWER_URL = prev;
  }
});
