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

test("every route answers by its access", async () => {
  const real = app.routes
    .filter((r) => r.method !== "ALL" && r.path.startsWith("/api") && !r.path.includes("*"))
    .map((r) => `${r.method} ${r.path}`);
  const listed = ROUTES.filter((r) => r.path.startsWith("/api")).map((r) => `${r.method} ${r.path}`);
  expect([...new Set(real)].sort()).toEqual([...new Set(listed)].sort());

  for (const r of ROUTES) {
    const path = sample(r.path);
    const none = await call(r.method, path);
    if (r.access === "public") expect(await none.text(), `${r.method} ${r.path} anon`).not.toContain("sign in first");
    else expect(none.status, `${r.method} ${r.path} anon`).toBe(401);

    if (r.access === "admin") {
      const res = await call(r.method, path, await signIn(app, users, "agent"));
      expect(res.status, `${r.method} ${r.path} agent`).toBe(403);
      expect(await res.json()).toEqual({ error: "admins only" });
    }
    const adm = await call(r.method, path, await signIn(app, users, "admin"));
    const txt = await adm.text();
    expect(txt, `${r.method} ${r.path} admin`).not.toMatch(/sign in first|admins only/);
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
