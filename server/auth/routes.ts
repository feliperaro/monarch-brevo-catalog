import { Hono, type MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { AuthError, type PublicUser, type Role, type User, type UserStore } from "./users";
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
  const body = async <T>(c: { req: { json: <U>() => Promise<U> } }) => {
    const v = await c.req.json<unknown>().catch(() => null);
    return (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Partial<T>;
  };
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

  const roleOf = (v: unknown): Role => {
    if (v !== "admin" && v !== "agent") throw new AuthError("role must be admin or agent");
    return v;
  };
  const inviteUrl = (token: string) => `/invite#${token}`;

  r.get("/api/users", (c) => c.json({ users: users.list() }));

  r.post("/api/users/invite", async (c) => {
    const b = await body<{ username: string; role: Role }>(c);
    const { user, token } = await users.invite(str(b.username), roleOf(b.role));
    return c.json({ user: toPublic(user), inviteUrl: inviteUrl(token) });
  });

  r.post("/api/users/:id/reinvite", async (c) => c.json({ inviteUrl: inviteUrl(await users.reinvite(c.req.param("id"))) }));

  r.post("/api/users/:id/active", async (c) => {
    const id = c.req.param("id");
    const b = await body<{ active: boolean }>(c);
    if (typeof b.active !== "boolean") throw new AuthError("active must be true or false");
    const target = users.get(id);
    if (!target) throw new AuthError("user not found");
    // Admins who can actually sign in: an invite that was never accepted does not count.
    const admins = users.list().filter((u) => u.role === "admin" && u.active && !u.pendingInvite);
    if (!b.active && admins.some((a) => a.id === id) && admins.length <= 1) throw new AuthError("cannot remove the last admin");
    await users.setActive(id, b.active);
    if (!b.active) sessions.endFor(id);
    return c.json({ ok: true });
  });

  return r;
}
