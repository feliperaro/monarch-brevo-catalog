import type { SessionInfo } from "./sessionState";
import type { Catalog, Capture, ReplayRun } from "../../server/catalog/schema";
import type { AuthMethod } from "../../server/connect/authProbe";
import type { DiscoveryEvent } from "../../server/discovery/job";
import type { AgentEvent } from "../../server/agent/loop";
import type { PublicUser, Role } from "../../server/auth/users";
import type { ActivityEntry } from "../../server/activity";

export type { PublicUser, Role, Catalog, Capture, ReplayRun, AuthMethod, DiscoveryEvent, AgentEvent };
export type Status = { apiKey: boolean; session: SessionInfo; anthropic: boolean; viewerUrl: string | null };

export type Dashboard = {
  status: Status | null; catalog: { public: number; private: number; both: number } | null;
  activity: { total: number; verified: number; failed: number; blocked?: number; recent: ActivityEntry[] };
  users?: { total: number; agents: number; pendingInvites: number };
};

export type AuthState = { setupNeeded: boolean; user: PublicUser | null };
export type Workspace = { product: string; productUrl: string; methods?: AuthMethod[] } | { product: null };

/** A 401 anywhere (a restart wipes sessions) sends the UI back to the login screen. A failed login is a 401 too, but only means wrong credentials. */
function unauthenticated(url: string, status: number) {
  if (status === 401 && url !== "/api/auth/login") window.dispatchEvent(new Event("unauthenticated"));
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  unauthenticated(url, r.status);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j as T;
}

export const api = {
  authState: () => req<AuthState>("GET", "/api/auth/state"),
  setup: (username: string, password: string) => req<{ user: PublicUser }>("POST", "/api/auth/setup", { username, password }),
  login: (username: string, password: string) => req<{ user: PublicUser }>("POST", "/api/auth/login", { username, password }),
  logout: () => req("POST", "/api/auth/logout"),
  acceptInvite: (token: string, password: string) => req<{ user: PublicUser }>("POST", "/api/auth/accept-invite", { token, password }),
  changePassword: (oldPassword: string, newPassword: string) => req("POST", "/api/auth/password", { oldPassword, newPassword }),
  dashboard: () => req<Dashboard>("GET", "/api/dashboard"),
  users: () => req<{ users: PublicUser[] }>("GET", "/api/users"),
  invite: (username: string, role: Role) => req<{ user: PublicUser; inviteUrl: string }>("POST", "/api/users/invite", { username, role }),
  reinvite: (id: string) => req<{ inviteUrl: string }>("POST", `/api/users/${id}/reinvite`),
  setActive: (id: string, active: boolean) => req("POST", `/api/users/${id}/active`, { active }),
  workspace: () => req<Workspace>("GET", "/api/workspace"),
  probe: (url: string) => req<{ product: string; methods: AuthMethod[]; specUrls: string[]; publicActions: number }>("POST", "/api/probe", { url }),
  status: (product: string) => req<Status>("GET", `/api/status/${product}`),
  saveApiKey: (product: string, apiKey: string) => req<{ ok: boolean; validatedWith: string | null; note?: string }>("POST", "/api/connect/apikey", { product, apiKey }),
  loginStart: (product: string, loginUrl: string) => req<{ loginId: string }>("POST", "/api/connect/login/start", { product, loginUrl }),
  loginFinish: (loginId: string) => req<{ appOrigin: string; cookieCount: number }>("POST", "/api/connect/login/finish", { loginId }),
  forget: (product: string, what: "apiKey" | "session") => req("POST", "/api/connect/forget", { product, what }),
  startDiscovery: (product: string, productUrl: string, mode: "full" | "publicOnly", maxPages?: number) => req<{ jobId: string }>("POST", "/api/discovery", { product, productUrl, mode, maxPages }),
  cancelDiscovery: (jobId: string) => req("POST", `/api/discovery/${jobId}/cancel`),
  lastDiscovery: (product: string) => req<{ jobId?: string; kind?: string; startedAt?: string; finished?: boolean; events: DiscoveryEvent[] }>("GET", `/api/discovery/last/${product}`),
  explore: (product: string, maxSteps: number) => req<{ jobId: string }>("POST", "/api/explore", { product, consent: true, maxSteps }),
  recordStart: (product: string) => req<{ jobId: string }>("POST", "/api/record/start", { product }),
  recordStop: (jobId: string) => req("POST", "/api/record/stop", { jobId }),
  catalog: (product: string) => req<Catalog>("GET", `/api/catalog/${product}`),
  capture: (product: string, id: string) => req<Capture>("GET", `/api/captures/${product}/${id}`),
  replay: (product: string, runId: string) => req<ReplayRun>("GET", `/api/replays/${product}/${runId}`),
  newChat: (product: string) => req<{ chatId: string }>("POST", "/api/chats", { product }),
  approve: (chatId: string, toolId: string, approve: boolean) => req("POST", `/api/chats/${chatId}/approvals/${toolId}`, { approve }),
};

export function jobEvents(jobId: string, onEvent: (e: DiscoveryEvent) => void): () => void {
  const es = new EventSource(`/api/discovery/${jobId}/events`);
  es.onmessage = (m) => {
    const e = JSON.parse(m.data) as DiscoveryEvent;
    onEvent(e);
    if (e.type === "done" || e.type === "error") es.close();
  };
  es.onerror = () => {
    es.close();
    // An EventSource cannot read the status: ask the server whether the session is still alive.
    api.authState().then((s) => { if (!s.user) window.dispatchEvent(new Event("unauthenticated")); }).catch(() => {});
  };
  return () => es.close();
}

/** POST that answers with text/event-stream (chat turns). */
export async function sendChat(chatId: string, text: string, onEvent: (e: AgentEvent) => void): Promise<void> {
  const r = await fetch(`/api/chats/${chatId}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  unauthenticated("", r.status);
  if (!r.ok || !r.body) {
    const j = await r.json().catch(() => ({}));
    onEvent({ type: "error", message: j.error ?? `HTTP ${r.status}` });
    return;
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = chunk.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
      if (data) onEvent(JSON.parse(data));
    }
  }
}
