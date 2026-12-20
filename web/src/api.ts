import type { SessionInfo } from "./sessionState";
import type { Catalog, Capture, ReplayRun } from "../../server/catalog/schema";
import type { AuthMethod } from "../../server/connect/authProbe";
import type { DiscoveryEvent } from "../../server/discovery/job";
import type { AgentEvent } from "../../server/agent/loop";
import type { ActivityEntry } from "../../server/activity";

export type { Catalog, Capture, ReplayRun, AuthMethod, DiscoveryEvent, AgentEvent };
export type KeyCheck = { ok: boolean | null; checkedAt: string; via?: string; ip?: string; reason?: string };
export type Status = { apiKey: boolean; apiKeyCheck?: KeyCheck; session: SessionInfo; anthropic: boolean; viewerUrl: string | null };

export type Dashboard = {
  status: Status | null; catalog: { public: number; private: number; both: number } | null;
  /** A discovery run on this machine ended done (the catalog in the repo does not count). */
  discovered?: boolean;
  activity: { total: number; verified: number; failed: number; blocked?: number; declined?: number; recent: ActivityEntry[] };
};

export type Workspace = { product: string; productUrl: string; methods?: AuthMethod[] } | { product: null };
export type Connection = { product: string; productUrl: string; methods?: AuthMethod[]; current: boolean; status: Status; catalog: { public: number; private: number; both: number } };

/** A refused request: the message the server gave, plus its whole JSON body (e.g. `ip` on Brevo's IP block). */
export class ApiError extends Error {
  status: number;
  body: Record<string, unknown>;
  constructor(message: string, status: number, body: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/** The address the server says the product blocked, when a refusal names one. */
export function blockedIpOf(e: unknown): string | undefined {
  return e instanceof ApiError && typeof e.body.ip === "string" ? e.body.ip : undefined;
}

/** What a person reads when the app's own server is down or restarting (the dev proxy answers 5xx with no JSON). */
export const serverDown = (status?: number) =>
  `The app's server didn't answer${status ? ` (HTTP ${status})` : ""}. Check the terminal running npm run dev, then try again.`;

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  let r: Response;
  try { r = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new ApiError(serverDown(), 0, {}); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(j.error ?? (r.status >= 500 && r.status <= 504 ? serverDown(r.status) : `HTTP ${r.status}`), r.status, j);
  return j as T;
}

export const api = {
  dashboard: () => req<Dashboard>("GET", "/api/dashboard"),
  workspace: () => req<Workspace>("GET", "/api/workspace"),
  connections: () => req<{ connections: Connection[] }>("GET", "/api/connections"),
  selectConnection: (product: string) => req<{ ok: true }>("POST", "/api/connections/select", { product }),
  probe: (url: string) => req<{ product: string; methods: AuthMethod[]; specUrls: string[]; publicActions: number }>("POST", "/api/probe", { url }),
  status: (product: string, recheck = false) => req<Status>("GET", `/api/status/${product}${recheck ? "?recheck=1" : ""}`),
  saveApiKey: (product: string, apiKey: string) => req<{ ok: boolean; validatedWith: string | null; note?: string }>("POST", "/api/connect/apikey", { product, apiKey }),
  loginStart: (product: string, loginUrl: string) => req<{ loginId: string }>("POST", "/api/connect/login/start", { product, loginUrl }),
  loginFinish: (loginId: string) => req<{ appOrigin: string; cookieCount: number }>("POST", "/api/connect/login/finish", { loginId }),
  forget: (product: string, what: "apiKey" | "session") => req("POST", "/api/connect/forget", { product, what }),
  startDiscovery: (product: string, productUrl: string, mode: "full" | "publicOnly" | "crawl", maxPages?: number) => req<{ jobId: string }>("POST", "/api/discovery", { product, productUrl, mode, maxPages }),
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
  es.onerror = () => es.close();
  return () => es.close();
}

/** POST that answers with text/event-stream (chat turns). */
export async function sendChat(chatId: string, text: string, onEvent: (e: AgentEvent) => void): Promise<void> {
  let r: Response;
  try { r = await fetch(`/api/chats/${chatId}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) }); }
  catch { onEvent({ type: "error", message: serverDown() }); return; }
  if (!r.ok || !r.body) {
    const j = await r.json().catch(() => ({}));
    onEvent({ type: "error", message: j.error ?? (r.status >= 500 && r.status <= 504 ? serverDown(r.status) : `HTTP ${r.status}`) });
    return;
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  // Every turn ends with done or error; a stream that stops before one was cut (a restart, a crash).
  let ended = false;
  const cut = () => { if (!ended) { ended = true; onEvent({ type: "error", message: serverDown() }); } };
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try { chunk = await reader.read(); }
    catch { cut(); return; }
    const { value, done } = chunk;
    if (done) { cut(); return; }
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = chunk.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n");
      if (!data) continue;
      let e: AgentEvent;
      try { e = JSON.parse(data); } catch { cut(); return; }
      if (e.type === "done" || e.type === "error") ended = true;
      onEvent(e);
    }
  }
}
