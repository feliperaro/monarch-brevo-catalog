import type { Role } from "./users";
import type { Action } from "../catalog/schema";

export type Access = "public" | "any" | "admin";

/** Who may call each API route. Paths use `:param`. Anything not listed needs an admin. */
export const ROUTES: { method: string; path: string; access: Access }[] = [
  { method: "GET", path: "/api/auth/state", access: "public" },
  { method: "POST", path: "/api/auth/setup", access: "public" },
  { method: "POST", path: "/api/auth/login", access: "public" },
  { method: "POST", path: "/api/auth/accept-invite", access: "public" },

  { method: "POST", path: "/api/auth/logout", access: "any" },
  { method: "POST", path: "/api/auth/password", access: "any" },
  { method: "GET", path: "/api/status/:product", access: "any" },
  { method: "GET", path: "/api/workspace", access: "any" },
  { method: "GET", path: "/api/dashboard", access: "any" },
  { method: "GET", path: "/api/catalog/:product", access: "any" },
  { method: "GET", path: "/api/captures/:product/:id", access: "any" },
  { method: "GET", path: "/api/replays/:product/:runId", access: "any" },
  { method: "POST", path: "/api/chats", access: "any" },
  { method: "POST", path: "/api/chats/:id/messages", access: "any" },
  { method: "POST", path: "/api/chats/:id/approvals/:toolId", access: "any" },

  { method: "GET", path: "/api/users", access: "admin" },
  { method: "POST", path: "/api/users/invite", access: "admin" },
  { method: "POST", path: "/api/users/:id/reinvite", access: "admin" },
  { method: "POST", path: "/api/users/:id/active", access: "admin" },
  { method: "POST", path: "/api/probe", access: "admin" },
  { method: "POST", path: "/api/connect/apikey", access: "admin" },
  { method: "POST", path: "/api/connect/login/start", access: "admin" },
  { method: "POST", path: "/api/connect/login/finish", access: "admin" },
  { method: "POST", path: "/api/connect/login/cancel", access: "admin" },
  { method: "POST", path: "/api/connect/forget", access: "admin" },
  { method: "POST", path: "/api/discovery", access: "admin" },
  { method: "GET", path: "/api/discovery/:jobId/events", access: "admin" },
  { method: "GET", path: "/api/discovery/last/:product", access: "admin" },
  { method: "POST", path: "/api/discovery/:jobId/cancel", access: "admin" },
  { method: "POST", path: "/api/explore", access: "admin" },
  { method: "POST", path: "/api/record/start", access: "admin" },
  { method: "POST", path: "/api/record/stop", access: "admin" },
];

const compiled = ROUTES.map((r) => ({
  ...r,
  re: new RegExp("^" + r.path.split("/").map((s) => (s.startsWith(":") ? "[^/]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/") + "/?$"),
}));

/** Access level for a request; unlisted routes fail closed to admin. */
export function routeAccess(method: string, path: string): Access {
  const m = method.toUpperCase();
  return compiled.find((r) => r.method === m && r.re.test(path))?.access ?? "admin";
}

/**
 * Role rule for running an action: null when allowed, else the refusal returned as the tool error.
 * Agents may not delete or send, and an unclear verb ("other", from Claude's labels) fails closed.
 */
export function actionAllowed(role: Role, action: Action, method: string): string | null {
  if (role === "admin") return null;
  if (!["delete", "send", "other"].includes(action.verb) && method.toUpperCase() !== "DELETE") return null;
  return `Blocked by this app (not by the product): your role here is ${role}, and deletes and sends need an admin of this app. Nothing was sent to the product. Tell the user an admin of this app has to run it.`;
}
