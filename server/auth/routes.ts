import { Hono, type MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { AuthError, type PublicUser, type User, type UserStore } from "./users";
import { SESSION_TTL_MS, type Sessions } from "./sessions";

export const COOKIE = "mc_session";
const PUBLIC = new Set(["/api/auth/state", "/api/auth/setup", "/api/auth/login", "/api/auth/accept-invite"]);

export type AuthEnv = { Variables: { user: User } };

const toPublic = (u: User): PublicUser => {
  const { passwordHash: _p, ...rest } = u;
  return { ...rest, pendingInvite: false };
};

/** Resolves the signed-in user from the cookie; inactive or unknown users have no session. */
function currentUser(users: UserStore, sessions: Sessions, token: string | undefined): User | undefined {
  const s = token ? sessions.get(token) : undefined;
  const user = s && users.get(s.userId);
  return user?.active ? user : undefined;
}

/** Every /api route except the public auth ones needs a session. Runs after the local-only checks. */
export function requireSession(users: UserStore, sessions: Sessions): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    if (PUBLIC.has(c.req.path)) return next();
    const user = currentUser(users, sessions, getCookie(c, COOKIE));
    if (!user) return c.json({ error: "sign in first" }, 401);
    c.set("user", user);
    await next();
  };
}

export function authRoutes(users: UserStore, sessions: Sessions) {
  const r = new Hono<AuthEnv>();
  const startSession = (c: Parameters<typeof setCookie>[0], user: User) =>
    setCookie(c, COOKIE, sessions.create(user), { httpOnly: true, sameSite: "Strict", path: "/", maxAge: SESSION_TTL_MS / 1000 });
  const body = async <T>(c: { req: { json: <U>() => Promise<U> } }) => (await c.req.json<T>().catch(() => ({}))) as Partial<T>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");

  r.onError((e, c) => c.json({ error: e.message }, e instanceof AuthError ? 400 : 500));

  r.get("/api/auth/state", (c) => {
    const user = currentUser(users, sessions, getCookie(c, COOKIE));
    return c.json({ setupNeeded: users.count() === 0, user: user ? toPublic(user) : null });
  });

  r.post("/api/auth/setup", async (c) => {
    const b = await body<{ username: string; password: string }>(c);
    const user = await users.createAdmin(str(b.username), str(b.password));
    startSession(c, user);
    return c.json({ user: toPublic(user) });
  });

  r.post("/api/auth/login", async (c) => {
    const b = await body<{ username: string; password: string }>(c);
    const user = users.verify(str(b.username), str(b.password));
    if (!user) return c.json({ error: "invalid username or password" }, 401);
    startSession(c, user);
    return c.json({ user: toPublic(user) });
  });

  r.post("/api/auth/logout", (c) => {
    const token = getCookie(c, COOKIE);
    if (token) sessions.end(token);
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  r.post("/api/auth/accept-invite", async (c) => {
    const b = await body<{ token: string; password: string }>(c);
    const user = await users.acceptInvite(str(b.token), str(b.password));
    startSession(c, user);
    return c.json({ user: toPublic(user) });
  });

  r.post("/api/auth/password", async (c) => {
    const b = await body<{ oldPassword: string; newPassword: string }>(c);
    await users.setPassword(c.get("user").id, str(b.oldPassword), str(b.newPassword));
    return c.json({ ok: true });
  });

  return r;
}
