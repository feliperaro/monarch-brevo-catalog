import { test, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp, type AppDeps } from "../server/app";
import { Vault } from "../server/vault";
import { CatalogStore } from "../server/catalog/store";
import { ActivityLog } from "../server/activity";

const H = { host: "127.0.0.1:5174" };
let app: ReturnType<typeof createApp>, dir: string;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "noauth-"));
  const vault = await Vault.open(join(dir, "v.enc"), randomBytes(32));
  const store = new CatalogStore(join(dir, "catalog"), "brevo");
  const deps = { vault, storeFor: () => store, client: null, anthropicConfigured: () => false } as AppDeps;
  app = createApp(deps);
});
const post = (path: string, body: unknown, headers: Record<string, string> = H) =>
  app.request(path, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });

test("the API answers without a sign-in", async () => {
  expect((await app.request("/api/status/brevo", { headers: H })).status).toBe(200);
});

test("there are no sign-in routes", async () => {
  expect((await app.request("/api/auth/state", { headers: H })).status).toBe(404);
  expect((await app.request("/api/users", { headers: H })).status).toBe(404);
});

test("the Host guard is still the gate", async () => {
  expect((await post("/api/connect/forget", { product: "brevo", what: "session" }, { host: "evil.test" })).status).toBe(403);
});

test("without a model the chat says so", async () => {
  const { chatId } = await (await post("/api/chats", { product: "brevo" })).json();
  const r = await post(`/api/chats/${chatId}/messages`, { text: "hi" });
  expect(r.status).toBe(400);
  expect((await r.json()).error).toMatch(/not configured|ANTHROPIC/i);
});

test("old activity lines with user fields still read", async () => {
  const file = join(dir, "activity.jsonl");
  writeFileSync(file, JSON.stringify({ at: "t", userId: "u1", username: "ana", chatId: "c", actionId: "contacts.getLists", actionName: "Get lists", ok: true, verified: false }) + "\n");
  const list = (await ActivityLog.open(file)).list();
  expect(list).toHaveLength(1);
  expect(list[0].actionId).toBe("contacts.getLists");
});
