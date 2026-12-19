import type { Hono } from "hono";
import type { Role, UserStore } from "../../server/auth/users";

/** Signs in as a user of the given role (created on first use) and returns the `cookie` header value. */
export async function signIn(app: Hono<any>, users: UserStore, role: Role = "admin"): Promise<string> {
  const username = `test-${role}`;
  const password = "correct-horse-battery";
  if (role === "admin" && users.count() === 0) await users.createAdmin(username, password);
  else if (!users.list().some((u) => u.username === username)) {
    const { token } = await users.invite(username, role);
    await users.acceptInvite(token, password);
  }
  const res = await app.request("http://127.0.0.1:5174/api/auth/login", {
    method: "POST",
    headers: { host: "127.0.0.1:5174", "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const set = res.headers.get("set-cookie") ?? "";
  const m = /mc_session=[0-9a-f]+/.exec(set);
  if (!m) throw new Error(`signIn failed: ${res.status}`);
  return m[0];
}
