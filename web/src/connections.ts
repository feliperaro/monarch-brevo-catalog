import type { AuthMethod, Status } from "./api";

export type Door = { mark: "done" | "attention" | "todo"; text: string };

/** One line per door (public API key, private sign-in) for a connection row. */
export function connectionSummary(s: Status | null): { public: Door; private: Door } {
  const k = s?.apiKeyCheck;
  const pub: Door = !s?.apiKey ? { mark: "todo", text: "Add an API key" }
    : k?.ok === false ? { mark: "attention", text: k.ip ? "API key refused from this IP" : "API key refused" }
    : { mark: "done", text: k?.ok ? "API key working" : "API key saved" };
  const se = s?.session;
  const priv: Door = !se?.connected ? { mark: "todo", text: "Sign in to run" }
    : se.alive === false ? { mark: "attention", text: "Sign-in expired" }
    : se.alive === true ? { mark: "done", text: "Signed in" }
    : { mark: "todo", text: "Signed in, not tested yet" };
  return { public: pub, private: priv };
}

export const displayName = (product: string) => product.charAt(0).toUpperCase() + product.slice(1);

/** Where Detect found a method: shown so the reviewer sees the app identified it, not that it was hard-coded. */
export function methodSource(m: AuthMethod): string {
  return m.kind === "webSession" ? `found the login page ${m.loginUrl}` : "found in the product's public OpenAPI spec";
}
