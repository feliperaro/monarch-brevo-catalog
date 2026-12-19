import { test, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../server/app";
import { Vault } from "../../server/vault";
import { CatalogStore } from "../../server/catalog/store";
import { UserStore } from "../../server/auth/users";
import { signIn } from "../helpers/session";

let app: ReturnType<typeof createApp>, users: UserStore, admin: string;
const H = { host: "127.0.0.1:5174", "content-type": "application/json" };
const call = (method: string, path: string, cookie?: string, body: unknown = {}) =>
  app.request("http://127.0.0.1:5174" + path, {
    method, headers: cookie ? { ...H, cookie } : H, ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
const PW = "correct-horse-battery";
const tokenOf = (url: string) => url.replace(/^\/invite#/, "");

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-users-api-"));
  const vault = await Vault.open(join(dir, "vault.enc"), randomBytes(32));
  const store = new CatalogStore(join(dir, "catalog"), "brevo");
  users = await UserStore.open(join(dir, "users.json"));
  app = createApp({ vault, storeFor: () => store, client: null, anthropicConfigured: () => false, users });
  admin = await signIn(app, users, "admin");
});

async function invite(username: string, role = "agent") {
  const res = await call("POST", "/api/users/invite", admin, { username, role });
  expect(res.status).toBe(200);
  return (await res.json()) as { user: { id: string; username: string; role: string }; inviteUrl: string };
}

test("an admin invites ana and her invite link signs her in as an agent", async () => {
  const { user, inviteUrl } = await invite("ana");
  expect(inviteUrl).toMatch(/^\/invite#[0-9a-f]{64}$/);
  expect(JSON.stringify(user)).not.toContain("passwordHash");
  const res = await call("POST", "/api/auth/accept-invite", undefined, { token: tokenOf(inviteUrl), password: PW });
  expect(res.status).toBe(200);
  expect(((await res.json()) as { user: { role: string } }).user.role).toBe("agent");

  const list = await (await call("GET", "/api/users", admin)).json() as { users: Record<string, unknown>[] };
  expect(list.users.map((u) => u.username).sort()).toEqual(["ana", "test-admin"]);
  expect(JSON.stringify(list)).not.toContain("passwordHash");
});

test("deactivating a user ends their open sessions", async () => {
  const { user, inviteUrl } = await invite("ana");
  const acc = await call("POST", "/api/auth/accept-invite", undefined, { token: tokenOf(inviteUrl), password: PW });
  const cookie = /mc_session=[0-9a-f]+/.exec(acc.headers.get("set-cookie") ?? "")![0];
  expect((await call("GET", "/api/status/brevo", cookie)).status).toBe(200);
  const off = await call("POST", `/api/users/${user.id}/active`, admin, { active: false });
  expect(off.status).toBe(200);
  expect((await call("GET", "/api/status/brevo", cookie)).status).toBe(401);
});

test("the last active admin cannot be deactivated", async () => {
  const me = users.list().find((u) => u.username === "test-admin")!;
  const res = await call("POST", `/api/users/${me.id}/active`, admin, { active: false });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "cannot remove the last admin" });

  const b = await invite("boss", "admin");
  await call("POST", "/api/auth/accept-invite", undefined, { token: tokenOf(b.inviteUrl), password: PW });
  expect((await call("POST", `/api/users/${me.id}/active`, admin, { active: false })).status).toBe(200);
});

test("reinvite replaces the old link", async () => {
  const { user, inviteUrl } = await invite("ana");
  const re = await call("POST", `/api/users/${user.id}/reinvite`, admin);
  expect(re.status).toBe(200);
  const next = ((await re.json()) as { inviteUrl: string }).inviteUrl;
  expect(next).toMatch(/^\/invite#/);
  const old = await call("POST", "/api/auth/accept-invite", undefined, { token: tokenOf(inviteUrl), password: PW });
  expect(old.status).toBe(400);
  expect(await old.json()).toEqual({ error: "invite is invalid or expired" });
  expect((await call("POST", "/api/auth/accept-invite", undefined, { token: tokenOf(next), password: PW })).status).toBe(200);
});

test("a deactivated user's invite does not work", async () => {
  const { user, inviteUrl } = await invite("ana");
  await call("POST", `/api/users/${user.id}/active`, admin, { active: false });
  const res = await call("POST", "/api/auth/accept-invite", undefined, { token: tokenOf(inviteUrl), password: PW });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "invite is invalid or expired" });
});

test("a pending admin invite does not count as an active admin", async () => {
  const me = users.list().find((u) => u.username === "test-admin")!;
  const boss = await invite("boss", "admin");
  const res = await call("POST", `/api/users/${me.id}/active`, admin, { active: false });
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({ error: "cannot remove the last admin" });
  expect((await call("POST", `/api/users/${boss.user.id}/active`, admin, { active: false })).status).toBe(200);
});

test("a JSON body of null is a 400, not a 500", async () => {
  const inv = await call("POST", "/api/users/invite", admin, null);
  expect(inv.status).toBe(400);
  const login = await call("POST", "/api/auth/login", undefined, null);
  expect(login.status).toBe(401);
  const act = await call("POST", `/api/users/x/active`, admin, null);
  expect(act.status).toBe(400);
});
