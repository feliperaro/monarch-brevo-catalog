import { test, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../server/app";
import { Vault } from "../../server/vault";
import { CatalogStore } from "../../server/catalog/store";
import { UserStore } from "../../server/auth/users";
import { ROUTES, routeAccess } from "../../server/auth/permissions";
import { signIn } from "../helpers/session";

let app: ReturnType<typeof createApp>, users: UserStore;
const H = { host: "127.0.0.1:5174", "content-type": "application/json" };
const call = (method: string, path: string, cookie?: string, body: unknown = {}) =>
  app.request("http://127.0.0.1:5174" + path, {
    method, headers: cookie ? { ...H, cookie } : H, ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
  });

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-perm-"));
  const vault = await Vault.open(join(dir, "vault.enc"), randomBytes(32));
  const store = new CatalogStore(join(dir, "catalog"), "brevo");
  users = await UserStore.open(join(dir, "users.json"));
  app = createApp({ vault, storeFor: () => store, client: null, anthropicConfigured: () => false, users });
});

const sample = (p: string) => p.replace(":product", "brevo").replace(/:(\w+)/g, "x1");

test("routeAccess matches params and fails closed", () => {
  expect(routeAccess("GET", "/api/status/brevo")).toBe("any");
  expect(routeAccess("POST", "/api/chats/abc/approvals/t1")).toBe("any");
  expect(routeAccess("POST", "/api/auth/login")).toBe("public");
  expect(routeAccess("POST", "/api/probe")).toBe("admin");
  expect(routeAccess("GET", "/api/not-listed")).toBe("admin");
  expect(routeAccess("DELETE", "/api/chats")).toBe("admin");
});

/** The spec's table, literal: the oracle. Task 4-5 rows are added with their routes. */
const EXPECTED: { method: string; path: string; access: string }[] = [
  ...["GET /api/auth/state", "POST /api/auth/setup", "POST /api/auth/login", "POST /api/auth/accept-invite"].map((s) => ({ s, access: "public" })),
  ...["POST /api/auth/logout", "POST /api/auth/password", "GET /api/status/:product", "GET /api/catalog/:product", "GET /api/captures/:product/:id",
    "GET /api/replays/:product/:runId", "POST /api/chats", "POST /api/chats/:id/messages", "POST /api/chats/:id/approvals/:toolId", "GET /api/workspace", "GET /api/dashboard"].map((s) => ({ s, access: "any" })),
  ...["POST /api/probe", "POST /api/connect/apikey", "POST /api/connect/login/start", "POST /api/connect/login/finish", "POST /api/connect/login/cancel",
    "POST /api/connect/forget", "POST /api/discovery", "GET /api/discovery/:jobId/events", "GET /api/discovery/last/:product", "POST /api/discovery/:jobId/cancel", "POST /api/explore",
    "POST /api/record/start", "POST /api/record/stop",
    "GET /api/users", "POST /api/users/invite", "POST /api/users/:id/reinvite", "POST /api/users/:id/active"].map((s) => ({ s, access: "admin" })),
].map(({ s, access }) => { const [method, path] = s.split(" "); return { method, path, access }; });
const key = (r: { method: string; path: string; access?: string }) => `${r.method} ${r.path}${r.access ? " " + r.access : ""}`;

test("every route answers by its access", async () => {
  expect(ROUTES.map(key).sort()).toEqual(EXPECTED.map(key).sort());
  const real = app.routes
    .filter((r) => r.method !== "ALL" && r.path.startsWith("/api") && !r.path.includes("*"))
    .map(key);
  expect([...new Set(real)].sort()).toEqual(EXPECTED.map((r) => key({ method: r.method, path: r.path })).sort());

  const blocked = (t: string) => /sign in first|admins only/.test(t);
  for (const r of EXPECTED) {
    const path = sample(r.path);
    const label = key(r);
    const none = await call(r.method, path);
    if (r.access === "public") expect(blocked(await none.text()), `${label} anon`).toBe(false);
    else { expect(none.status, `${label} anon`).toBe(401); expect(await none.json()).toEqual({ error: "sign in first" }); }

    const ag = await call(r.method, path, await signIn(app, users, "agent"));
    if (r.access === "admin") { expect(ag.status, `${label} agent`).toBe(403); expect(await ag.json()).toEqual({ error: "admins only" }); }
    else expect(blocked(await ag.text()), `${label} agent`).toBe(false);

    const adm = await call(r.method, path, await signIn(app, users, "admin"));
    expect(blocked(await adm.text()), `${label} admin`).toBe(false);
  }
});

test("an agent cannot use another user's chat", async () => {
  const a = await signIn(app, users, "agent");
  const { chatId } = await (await call("POST", "/api/chats", a, { product: "brevo" })).json() as { chatId: string };
  // second agent
  const { token } = await users.invite("test-agent-b", "agent");
  await users.acceptInvite(token, "correct-horse-battery");
  const login = await call("POST", "/api/auth/login", undefined, { username: "test-agent-b", password: "correct-horse-battery" });
  const b = /mc_session=[0-9a-f]+/.exec(login.headers.get("set-cookie") ?? "")![0];
  const admin = await signIn(app, users, "admin");
  for (const cookie of [b, admin]) {
    for (const [path, body] of [[`/api/chats/${chatId}/messages`, { text: "hi" }], [`/api/chats/${chatId}/approvals/t1`, { approve: true }]] as const) {
      const res = await call("POST", path, cookie, body);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "not your chat" });
    }
  }
});
