import { Ajv } from "ajv";
import addFormatsImport from "ajv-formats";
import type { Action, Binding, ReplayRun, ValueSource } from "../catalog/schema";
import type { Vault } from "../vault";
import { cookieHeaderFor, type StorageState } from "../connect/session";
import { expandSecrets, redactHeaders, redactUrl, redactValue } from "../catalog/redact";

export type ExecError = { code: "VALIDATION" | "SESSION_EXPIRED" | "AUTH" | "HTTP" | "NETWORK" | "NOT_CONNECTED" | "BLOCKED"; message: string; details?: unknown };
export type ExecResult = {
  ok: boolean; status: number; binding: "public" | "private"; request: ReplayRun["request"];
  /** what the model sees: the parsed body, cut to MAX_RESULT_CHARS */
  body: unknown; truncated: boolean;
  /** the parsed body before cutting, so a replay file can be redacted by key before it is cut; never sent to the model */
  rawBody?: unknown;
  error?: ExecError;
};

export const MAX_RESULT_CHARS = 20_000;
const TIMEOUT_MS = 30_000;

const addFormats = (addFormatsImport as any).default ?? addFormatsImport;
const ajv = new Ajv({ allErrors: true, coerceTypes: true, strict: false, useDefaults: false, logger: false });
addFormats(ajv);
const compiled = new WeakMap<object, ReturnType<typeof ajv.compile>>();

export function pickBinding(a: Action, prefer?: "public" | "private"): Binding {
  return a.bindings.find((b) => b.kind === prefer) ?? a.bindings.find((b) => b.kind === "public") ?? a.bindings[0];
}

/** Validate params against the binding's input schema, coercing types in place ("3" -> 3); null when valid. */
export function validateParams(b: Pick<Binding, "inputSchema">, params: Record<string, unknown>): string | null {
  let fn = compiled.get(b.inputSchema as object);
  if (!fn) { fn = ajv.compile(b.inputSchema); compiled.set(b.inputSchema as object, fn); }
  if (fn(params)) return null;
  return (fn.errors ?? []).map((e) => {
    const where = e.instancePath ? e.instancePath.slice(1).replace(/\//g, ".") : "";
    if (e.keyword === "required") return `missing required param "${(e.params as any).missingProperty}"`;
    if (e.keyword === "additionalProperties") return `unknown param "${(e.params as any).additionalProperty}"`;
    return `"${where || "params"}" ${e.message}`;
  }).join("; ");
}

function setAt(obj: any, pointer: string, value: unknown): any {
  const parts = pointer.split("/").filter(Boolean).map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  if (!parts.length) return value;
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur[parts[i]] === undefined || typeof cur[parts[i]] !== "object" || cur[parts[i]] === null) cur[parts[i]] = /^\d+$/.test(parts[i + 1]) ? [] : {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
}

const PLACEHOLDER = /^<[^<>]+>$/;
function dropPlaceholders(v: unknown): unknown {
  if (Array.isArray(v)) return v.filter((x) => !(typeof x === "string" && PLACEHOLDER.test(x))).map(dropPlaceholders);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).filter(([, x]) => !(typeof x === "string" && PLACEHOLDER.test(x))).map(([k, x]) => [k, dropPlaceholders(x)]));
  }
  return v;
}

function cookieValue(ss: StorageState | undefined, name: string, url: string): string | undefined {
  const pair = (ss ? cookieHeaderFor(ss, url) : "").split("; ").find((p) => p.startsWith(`${name}=`));
  if (pair) return pair.slice(name.length + 1);
  // The app's own script can read a cookie of its host and send it as a header to another host (app.x.com → api.x.com).
  const now = Date.now() / 1000;
  return ss?.cookies.find((c) => c.name === name && !(c.expires > 0 && c.expires < now))?.value;
}

function localStorageValue(ss: StorageState | undefined, s: { origin: string; key: string; prefix?: string }): string | undefined {
  const item = (o?: StorageState["origins"][number]) => o?.localStorage?.find((x) => x.name === s.key);
  const it = item(ss?.origins?.find((o) => o.origin === s.origin)) ?? ss?.origins?.map(item).find(Boolean);
  return it ? (s.prefix ?? "") + it.value : undefined;
}

function resolve(source: ValueSource, creds: { storageState?: StorageState; vault: Vault }, url: string): string | undefined {
  switch (source.kind) {
    case "static": return source.value;
    case "cookie": return cookieValue(creds.storageState, source.cookie, url);
    case "localStorage": return localStorageValue(creds.storageState, source);
    case "vault": return creds.vault.get(source.ref);
  }
}

/** Build a fetch request for a binding. Pure apart from reading credentials. */
export function buildRequest(b: Binding, params: Record<string, unknown>, creds: { apiKey?: string; storageState?: StorageState; vault: Vault }): { url: string; init: RequestInit; body?: unknown } {
  let path = b.pathTemplate;
  const query = new URLSearchParams(b.queryTemplate ?? {});
  let body: unknown = b.bodyTemplate !== undefined ? structuredClone(b.bodyTemplate) : undefined;
  for (const m of b.params) {
    const v = params[m.name];
    if (v === undefined) continue;
    if (m.in === "path") path = path.replace(`{${m.pointer}}`, encodeURIComponent(String(v)));
    else if (m.in === "query") { query.delete(m.pointer); (Array.isArray(v) ? v : [v]).forEach((x) => query.append(m.pointer, typeof x === "object" ? JSON.stringify(x) : String(x))); }
    else body = setAt(body ?? {}, m.pointer, v);
  }
  // Session values captured in the path or query are rebuilt from the session, never stored in the catalog.
  if (b.auth.type === "session") for (const s of b.urlSecrets ?? []) {
    const v = resolve(s.source, creds, `${b.baseUrl}${path}`);
    if (v === undefined) continue;
    if (s.in === "path") path = path.replace(`{${s.key}}`, encodeURIComponent(v)); else query.set(s.key, v);
  }
  if (body !== undefined) body = dropPlaceholders(body);
  const qs = query.toString();
  const url = `${b.baseUrl.replace(/\/$/, "")}${path}${qs ? (path.includes("?") ? "&" : "?") + qs : ""}`;

  const headers = new Headers();
  if (b.auth.type === "apiKey") {
    headers.set(b.auth.header, creds.apiKey ?? "");
    headers.set("accept", "application/json");
  } else {
    for (const r of b.auth.headers) {
      const v = resolve(r.source, creds, url);
      if (v !== undefined) headers.set(r.name, v);
    }
    const cookie = creds.storageState ? cookieHeaderFor(creds.storageState, url) : "";
    if (cookie) headers.set("cookie", cookie);
    // The signed-in browser's identity: a session cookie sent as "node" makes Brevo revoke the whole session.
    const id = creds.storageState?.identity;
    if (id?.userAgent) {
      headers.set("user-agent", id.userAgent);
      if (id.platform) headers.set("sec-ch-ua-platform", `"${id.platform}"`);
      headers.set("sec-fetch-site", "same-site");
      headers.set("sec-fetch-mode", "cors");
      headers.set("sec-fetch-dest", "empty");
    }
    // Secret body fields (CSRF tokens…) are rebuilt from the session, never stored in the catalog.
    for (const s of b.bodySecrets ?? []) {
      const v = resolve(s.source, creds, url);
      if (v !== undefined) body = setAt(body ?? {}, s.pointer, v);
    }
  }

  let payload: BodyInit | undefined;
  if (body !== undefined && b.method !== "GET") {
    if ((b.contentType === "form" || b.contentType === "multipart") && body && typeof body === "object") {
      const entries = Object.entries(body as Record<string, unknown>).map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : String(v)]);
      if (b.contentType === "multipart") { const fd = new FormData(); entries.forEach(([k, v]) => fd.append(k, v)); payload = fd; headers.delete("content-type"); }
      else { payload = new URLSearchParams(entries).toString(); headers.set("content-type", "application/x-www-form-urlencoded"); }
    } else {
      payload = JSON.stringify(body);
      headers.set("content-type", "application/json");
    }
  }
  return { url, init: { method: b.method, headers, body: payload, redirect: "manual" }, body };
}

/** Cut a body to MAX_RESULT_CHARS (as a string). Redact by key before calling this on anything that gets stored. */
export function truncate(body: unknown): { body: unknown; truncated: boolean } {
  const s = typeof body === "string" ? body : JSON.stringify(body);
  if (!s || s.length <= MAX_RESULT_CHARS) return { body, truncated: false };
  return { body: s.slice(0, MAX_RESULT_CHARS) + "…[truncated]", truncated: true };
}

const LOGIN_PATH = /login|signin|sign-in|auth/i;

/** Validate params, execute the chosen binding over HTTP, and classify the outcome. Never throws. */
export async function executeAction(
  a: Action, params: Record<string, unknown>,
  deps: { vault: Vault; product: string; prefer?: "public" | "private"; fetch?: typeof fetch; loginHosts?: string[] },
): Promise<ExecResult> {
  const b = pickBinding(a, deps.prefer);
  const known = expandSecrets(deps.vault.values());
  const params2 = structuredClone(params ?? {});
  const base = { binding: b.kind, truncated: false } as const;
  const emptyReq = { method: b.method, url: `${b.baseUrl}${b.pathTemplate}`, headers: {} };

  const invalid = validateParams(b, params2);
  if (invalid) return { ...base, ok: false, status: 0, request: emptyReq, body: null, error: { code: "VALIDATION", message: `Invalid params for ${a.id}: ${invalid}. Use describe_action to see the input schema; look up ids with a read action instead of guessing.` } };

  const apiKey = b.auth.type === "apiKey" ? deps.vault.get(b.auth.ref) : undefined;
  const ssRaw = b.auth.type === "session" ? deps.vault.get(b.auth.ref) : undefined;
  if (b.auth.type === "apiKey" && !apiKey) return { ...base, ok: false, status: 0, request: emptyReq, body: null, error: { code: "NOT_CONNECTED", message: "No API key saved. Add it on the Connect page." } };
  if (b.auth.type === "session" && !ssRaw) return { ...base, ok: false, status: 0, request: emptyReq, body: null, error: { code: "NOT_CONNECTED", message: "No signed-in session saved. Sign in on the Connect page." } };

  const { url, init, body: sentBody } = buildRequest(b, params2, { apiKey, storageState: ssRaw ? JSON.parse(ssRaw) : undefined, vault: deps.vault });
  const headerObj: Record<string, string> = {};
  new Headers(init.headers).forEach((v, k) => (headerObj[k] = v));
  const request: ReplayRun["request"] = {
    method: b.method, url: redactUrl(url, known), headers: redactHeaders(headerObj, known),
    ...(sentBody !== undefined ? { body: redactValue(sentBody, known) } : {}),
  };

  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    return { ...base, ok: false, status: 0, request, body: null, error: { code: "NETWORK", message: `Request failed: ${(e as Error).message}` } };
  }
  const ct = res.headers.get("content-type") ?? "";
  const text = await res.text().catch(() => "");
  let parsed: unknown = text;
  if (/json/i.test(ct) || /^\s*[[{]/.test(text)) { try { parsed = JSON.parse(text); } catch { /* keep text */ } }
  const rawBody = text === "" ? null : parsed;
  const { body, truncated } = truncate(rawBody);
  const out = { ...base, status: res.status, request, body, truncated, rawBody };

  if (b.kind === "private") {
    const loc = res.headers.get("location") ?? "";
    let toLogin = false;
    if (res.status >= 300 && res.status < 400 && loc) {
      try { const u = new URL(loc, url); toLogin = (deps.loginHosts ?? []).includes(u.hostname) || LOGIN_PATH.test(u.hostname + u.pathname); } catch { /* ignore */ }
    }
    if (res.status === 401 || res.status === 403 || toLogin || (res.ok && /text\/html/i.test(ct))) {
      return { ...out, ok: false, body: null, rawBody: null, error: { code: "SESSION_EXPIRED", message: "The signed-in session is no longer valid (the app answered with a login page or 401/403). On the Connect page, click Forget, then Sign in again, then retry." } };
    }
  } else if (res.status === 401 || res.status === 403) {
    const serverMsg = typeof parsed === "object" && parsed ? (parsed as any).message ?? JSON.stringify(parsed) : String(text).slice(0, 300);
    return { ...out, ok: false, error: authError(res.status, String(serverMsg)) };
  }
  if (!res.ok) return { ...out, ok: false, error: { code: "HTTP", message: `HTTP ${res.status}`, details: body } };
  return { ...out, ok: true };
}

/** The address in an unrecognised-IP refusal: a full IPv6 or IPv4 address only, so a following word is never read as one. */
export function blockedIp(message: string): string | undefined {
  if (!/unrecogni[sz]ed IP/i.test(message)) return undefined;
  return message.match(/IP(?: address)?\s+([0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}|\d{1,3}(?:\.\d{1,3}){3})/i)?.[1];
}

/**
 * What a refused API key call tells the person (and the agent, which repeats it). An unrecognised-IP refusal becomes one
 * plain instruction; the IP itself travels in details.ip, where Connect reads it to show "Approve this IP".
 */
export function authError(status: number, serverMsg: string): ExecError {
  if (/unrecogni[sz]ed IP/i.test(serverMsg)) {
    const ip = blockedIp(serverMsg);
    const link = serverMsg.match(/https?:\/\/\S+/)?.[0]?.replace(/[.,]$/, "");
    return { code: "AUTH", ...(ip ? { details: { ip } } : {}), message: "Blocked: unrecognised IP address. This machine's IP isn't on the account's authorised list yet. " +
      `Approve it ${link ? `at ${link}` : "in the product's security settings (authorised IPs)"} (or turn IP blocking off there), then try again.` };
  }
  return { code: "AUTH", message: `The API key was rejected (${status}): ${serverMsg.replace(/\.$/, "")}. Paste a new key on the Connect page.` };
}
