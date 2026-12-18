import { registrableDomain } from "../config";

/**
 * The explorer's safety rules, enforced in code on every request the browser makes and every value it types.
 * They work whatever the UI language: they look at requests, not button labels.
 */

export type GuardState = {
  productDomain: string;
  testEmail?: string;
  /** Ids the explorer's own mc-test- creates returned: the only objects it may change or delete. */
  createdIds: Set<string>;
  deletedIds: Set<string>;
  blocked: { method: string; url: string; reason: string }[];
};
export type GuardRequest = { method: string; url: string; body?: string };
export type GuardDecision = { allow: true } | { allow: false; reason: string };

export const TEST_PREFIX = "mc-test-";

export function newGuardState(productDomain: string, testEmail?: string): GuardState {
  return { productDomain, testEmail: testEmail?.trim().toLowerCase() || undefined, createdIds: new Set(), deletedIds: new Set(), blocked: [] };
}

const TELEMETRY_SEGMENT = /^(events?|track|collect|rum|telemetry|metrics|analytics|log)$/i;
const DESTRUCTIVE = /delete|remove|purge|unsubscribe|blacklist|blocklist|archive|deactivate|cancel|empty|reset/i;
const SEND = /send|schedule|test-?mail|dispatch|enviar/i;
/** POST endpoints that only read: whole path segments (or their -/_ parts), so "/contacts/lists" (a create) is not one. */
const READ_WORD = /^(search|query|count|listing|filter|lookup|preview|validate|exists|stats|aggregate|suggest|autocomplete)$/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

const ok: GuardDecision = { allow: true };

function parse(body?: string): unknown {
  if (!body) return undefined;
  try { return JSON.parse(body); } catch { return body; }
}

/** Every primitive value in a JSON body (or the raw text when it is not JSON), as strings. */
function values(v: unknown, out: string[] = []): string[] {
  if (v === null || v === undefined) return out;
  if (typeof v === "object") Object.values(v as object).forEach((x) => values(x, out));
  else out.push(String(v));
  return out;
}

function segments(u: URL): string[] {
  return u.pathname.split("/").filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
}

/** Ids of the explorer's own objects named by this request (path segment, query value or body value). */
function ownIds(r: GuardRequest, u: URL, s: GuardState): string[] {
  const named = new Set([...segments(u), ...u.searchParams.values(), ...values(parse(r.body))]);
  return [...s.createdIds].filter((id) => named.has(id));
}

/** The request touches only test data: one of the explorer's own ids, or an mc-test- value. */
function own(r: GuardRequest, u: URL, s: GuardState): boolean {
  return ownIds(r, u, s).length > 0 || decodeURIComponent(u.href).includes(TEST_PREFIX) || (r.body ?? "").includes(TEST_PREFIX);
}

function block(r: GuardRequest, s: GuardState, reason: string): GuardDecision {
  s.blocked.push({ method: r.method.toUpperCase(), url: r.url, reason });
  return { allow: false, reason };
}

export function guardRequest(r: GuardRequest, s: GuardState): GuardDecision {
  let u: URL;
  try { u = new URL(r.url); } catch { return ok; }
  if (!/^https?:$/.test(u.protocol)) return ok;
  // 1. Third-party hosts (analytics, CDNs) cannot change the user's data in this product.
  if (registrableDomain(u.toString()) !== s.productDomain) return ok;
  const method = r.method.toUpperCase();
  const segs = segments(u);
  // 2. First-party telemetry.
  if (segs.some((x) => TELEMETRY_SEGMENT.test(x))) return ok;
  // 3. Destructive, whatever the method (a GET can unsubscribe someone).
  if (method === "DELETE" || DESTRUCTIVE.test(u.pathname)) {
    return own(r, u, s) ? ok : block(r, s, "destructive request on an object the explorer did not create");
  }
  const isRead = method === "GET" || method === "HEAD" || method === "OPTIONS";
  // 4. Sending: only a test email to TEST_EMAIL, alone.
  if (!isRead && SEND.test(u.pathname)) {
    if (!s.testEmail) return block(r, s, "sending is disabled: set TEST_EMAIL in .env to allow a test email to your own address");
    const emails = (r.body ?? "").match(EMAIL)?.map((e) => e.toLowerCase()) ?? [];
    if (!emails.includes(s.testEmail) || emails.some((e) => e !== s.testEmail)) return block(r, s, "sending is limited to a test email to TEST_EMAIL");
    return ok;
  }
  // 5. Reads.
  if (isRead) return ok;
  // 6. POSTs that only read (search, count…).
  if (method === "POST" && segs.some((x) => READ_WORD.test(x) || x.split(/[-_]/).some((p) => READ_WORD.test(p)))) return ok;
  // 7. Updates only on the explorer's own objects.
  if (method === "PUT" || method === "PATCH") return own(r, u, s) ? ok : block(r, s, "update of an object the explorer did not create");
  // 8. Creates only with mc-test- data.
  return (r.body ?? "").includes(TEST_PREFIX) ? ok : block(r, s, `creates must use ${TEST_PREFIX} names`);
}

const ID_KEY = /^(id|_id|uuid)$/i;

/** Ids of the created object: a top-level id, and ids of objects that hold an mc-test- value (never e.g. a folderId it points to). */
function createdIdsIn(v: unknown, top = true, out: string[] = []): string[] {
  if (!v || typeof v !== "object") return out;
  if (Array.isArray(v)) { v.forEach((x) => createdIdsIn(x, false, out)); return out; }
  const entries = Object.entries(v);
  const holdsTest = entries.some(([, x]) => typeof x === "string" && x.startsWith(TEST_PREFIX));
  for (const [k, x] of entries) {
    if (ID_KEY.test(k) && (typeof x === "string" || typeof x === "number") && (top || holdsTest)) out.push(String(x));
    else if (x && typeof x === "object") createdIdsIn(x, false, out);
  }
  return out;
}

/** Learn from an answer: ids the explorer's creates returned, and which of its objects it deleted. */
export function noteResponse(r: GuardRequest, status: number, body: string | undefined, s: GuardState): void {
  if (status < 200 || status >= 300) return;
  let u: URL;
  try { u = new URL(r.url); } catch { return; }
  if (registrableDomain(u.toString()) !== s.productDomain) return;
  const method = r.method.toUpperCase();
  if (method === "DELETE" || DESTRUCTIVE.test(u.pathname)) {
    for (const id of ownIds(r, u, s)) s.deletedIds.add(id);
    return;
  }
  if (method === "POST" && (r.body ?? "").includes(TEST_PREFIX)) for (const id of createdIdsIn(parse(body))) s.createdIds.add(id);
}

/** Ids the explorer created and has not deleted. */
export function leftovers(s: GuardState): string[] {
  return [...s.createdIds].filter((id) => !s.deletedIds.has(id));
}

const SEARCH_FIELD = /search|pesquis|busca|filtr|procur/i;

export function checkTypedText(text: string, field: { role: string; type?: string; name?: string; placeholder?: string }, s: GuardState): GuardDecision {
  if (field.role === "searchbox" || field.type === "search" || SEARCH_FIELD.test(field.name ?? "") || SEARCH_FIELD.test(field.placeholder ?? "")) return ok;
  if (text.startsWith(TEST_PREFIX)) return ok;
  if (s.testEmail && text.trim().toLowerCase() === s.testEmail) return ok;
  return { allow: false, reason: `type only ${TEST_PREFIX} values, TEST_EMAIL, or search terms` };
}
