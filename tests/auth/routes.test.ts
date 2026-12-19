import { test, expect, beforeEach, afterEach, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../server/app";
import { Vault } from "../../server/vault";
import { CatalogStore } from "../../server/catalog/store";
import { UserStore } from "../../server/auth/users";
import { signIn } from "../helpers/session";

let app: ReturnType<typeof createApp>, users: UserStore;
const H = { host: "127.0.0.1:5174", "content-type": "application/json" };
const post = (path: string, body: unknown, cookie?: string) =>
  app.request("http://127.0.0.1:5174" + path, { method: "POST", headers: cookie ? { ...H, cookie } : H, body: JSON.stringify(body) });
const get = (path: string, cookie?: string) =>
  app.request("http://127.0.0.1:5174" + path, { headers: cookie ? { host: H.host, cookie } : { host: H.host } });
const PW = "correct-horse-battery";

beforeEach(async () => {
  const dir = mkdtempSync(join(tmpdir(), "mc-auth-"));
  const vault = await Vault.open(join(dir, "vault.enc"), randomBytes(32));
  const store = new CatalogStore(join(dir, "catalog"), "brevo");
  users = await UserStore.open(join(dir, "users.json"));
  app = createApp({ vault, storeFor: () => store, client: null, anthropicConfigured: () => false, users });
});
afterEach(() => vi.useRealTimers());

test("first run reports setupNeeded", async () => {
  expect(await (await get("/api/auth/state")).json()).toEqual({ setupNeeded: true, user: null });
});

test("setup sets the session cookie and only works once", async () => {
  const r = await post("/api/auth/setup", { username: "boss", password: PW });
  expect(r.status).toBe(200);
  expect(r.headers.get("set-cookie")).toMatch(/^mc_session=[0-9a-f]{64}; .*HttpOnly.*SameSite=Strict/i);
  expect(JSON.stringify(await r.json())).not.toContain("passwordHash");
  expect((await post("/api/auth/setup", { username: "other", password: PW })).status).toBe(400);
});

test("unknown user and wrong password get the same 401", async () => {
  await users.createAdmin("boss", PW);
  const a = await post("/api/auth/login", { username: "nobody", password: PW });
  const b = await post("/api/auth/login", { username: "boss", password: "wrong-password-1" });
  expect(a.status).toBe(401);
  expect(b.status).toBe(401);
  expect(await a.json()).toEqual({ error: "invalid username or password" });
  expect(await b.json()).toEqual({ error: "invalid username or password" });
});

test("API needs a session", async () => {
  const none = await get("/api/status/brevo");
  expect(none.status).toBe(401);
  expect(await none.json()).toEqual({ error: "sign in first" });
  const cookie = await signIn(app, users, "admin");
  expect((await get("/api/status/brevo", cookie)).status).toBe(200);
});

test("state with a cookie returns the public user", async () => {
  const cookie = await signIn(app, users, "admin");
  const s = await (await get("/api/auth/state", cookie)).json();
  expect(s.setupNeeded).toBe(false);
  expect(s.user.username).toBe("test-admin");
  expect(s.user.passwordHash).toBeUndefined();
});

test("logout ends the session", async () => {
  const cookie = await signIn(app, users, "admin");
  expect((await post("/api/auth/logout", {}, cookie)).status).toBe(200);
  expect((await get("/api/status/brevo", cookie)).status).toBe(401);
});

test("a session older than 12 hours is rejected", async () => {
  vi.useFakeTimers();
  const cookie = await signIn(app, users, "admin");
  vi.advanceTimersByTime(11 * 3600_000);
  expect((await get("/api/status/brevo", cookie)).status).toBe(200);
  vi.advanceTimersByTime(2 * 3600_000);
  expect((await get("/api/status/brevo", cookie)).status).toBe(401);
});

test("a deactivated user has no session", async () => {
  const admin = await signIn(app, users, "admin");
  const agent = await signIn(app, users, "agent");
  expect((await get("/api/status/brevo", agent)).status).toBe(200);
  await users.setActive(users.list().find((u) => u.username === "test-agent")!.id, false);
  expect((await get("/api/status/brevo", agent)).status).toBe(401);
  expect((await get("/api/status/brevo", admin)).status).toBe(200);
});

test("accept-invite signs the user in; password change checks the old password", async () => {
  await users.createAdmin("boss", PW);
  const { token } = await users.invite("newbie", "agent");
  const r = await post("/api/auth/accept-invite", { token, password: PW });
  expect(r.status).toBe(200);
  const cookie = /mc_session=[0-9a-f]+/.exec(r.headers.get("set-cookie")!)![0];
  expect((await post("/api/auth/accept-invite", { token, password: PW })).status).toBe(400);
  expect((await post("/api/auth/password", { oldPassword: "nope-nope-nope", newPassword: "another-long-one" }, cookie)).status).toBe(400);
  expect((await post("/api/auth/password", { oldPassword: PW, newPassword: "another-long-one" }, cookie)).status).toBe(200);
});
