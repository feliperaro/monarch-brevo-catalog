import { registrableDomain } from "../config";

/**
 * The explorer's safety rules, enforced in code on every request the browser makes and every value it types.
 * They work whatever the UI language: they look at requests, not button labels. They are allow-lists: a request
 * that changes something passes only when it provably touches the explorer's own objects.
 */

/** An object the explorer created: the host and collection it was created in, and the id the answer gave it. */
export type OwnObject = { host: string; collection: string; id: string };

export type GuardState = {
  productDomain: string;
  testEmail?: string;
  /** Ids the explorer's own mc-test- creates returned (for the leftover list). */
  createdIds: Set<string>;
  /** The same objects with the collection they live in: the only objects it may change or delete. */
  owned: OwnObject[];
  /** Own objects deleted, as "host collection id". */
  deletedIds: Set<string>;
  /** Creates that succeeded but whose answer named no id: "METHOD host/path", reported as leftovers to check by hand. */
  unknownCreates: string[];
  /** Test emails sent so far: one is allowed per run. */
  sends: number;
  blocked: { method: string; url: string; reason: string }[];
};
/** navigation: a page load in the main frame (a click on a link, a form post, a redirect). */
export type GuardRequest = { method: string; url: string; body?: string; navigation?: boolean };
export type GuardDecision = { allow: true } | { allow: false; reason: string };

export const TEST_PREFIX = "mc-test-";

export function newGuardState(productDomain: string, testEmail?: string): GuardState {
  return { productDomain, testEmail: testEmail?.trim().toLowerCase() || undefined, createdIds: new Set(), owned: [], deletedIds: new Set(), unknownCreates: [], sends: 0, blocked: [] };
}

const DESTRUCTIVE = /delete|remove|purge|unsubscribe|blacklist|blocklist|archive|deactivate|cancel|empty|reset/i;
const SEND_PATH = /send|schedule|test-?mail|dispatch|enviar/i;
const SEND_SEGMENT = /^(messages?|repl(y|ies)|sms|whatsapp)$/i;
/** Sign-out ends the user's real session, whatever the method. */
const SESSION_END = /^(logout|log-out|signout|sign-out|sign_out|sair|disconnect)(\.\w+)?$/i;
/** Pages the explorer never opens: sign-out, billing, destructive pages. */
const DENY_PAGE = /logout|log-out|signout|sign-out|disconnect|delete|remove|unsubscribe|cancel|deactivate|billing|upgrade|checkout|payment|invoice|subscription|plans?\b/i;
/** POST endpoints that only read: whole path segments only, so "/contacts/lists" (a create) or "/search-settings" (a save) is not one. */
const READ_WORD = /^(search|query|count|listing|filter|lookup|preview|validate|exists|stats|aggregate|suggest|autocomplete)$/i;
/** First-party hosts that only collect telemetry (rum.brevo.com…). Path words like /events or /log exempt nothing: they can be real data. */
const TELEMETRY_HOST = /^(rum|telemetry|metrics|analytics|sentry|stats|beacon|collector)\b/i;
/** Other sites a page may write to: analytics and error reporting only. Payments and sibling products are blocked. */
const ANALYTICS_HOST = /(^|\.)(google-analytics\.com|googletagmanager\.com|doubleclick\.net|amplitude\.com|segment\.(io|com)|sentry\.io|datadoghq\.(com|eu)|hotjar\.(com|io)|mixpanel\.com|clarity\.ms|fullstory\.com|heapanalytics\.com|cloudflareinsights\.com|nr-data\.net|newrelic\.com|launchdarkly\.com|statsig(api)?\.(com|net)|intercom\.io|facebook\.(com|net)|linkedin\.com|bing\.com)$/i;
/** Path segments that name an action, not a collection: stripped to find the collection an object lives in. */
const ACTION_SEGMENT = /^(create|new|add|save|update|edit|duplicate|copy|clone|bulk|batch|import|delete|remove|purge|archive|send\w*|schedule)$/i;
const COPY_SEGMENT = /^(duplicate|copy|clone)$/i;
/** POSTs that change many or unknown objects at once: never a create. */
const CHANGE_SEGMENT = /^(graphql|bulk|batch|import|mass)([-_].*)?$|[-_](update|edit|save|set|move|assign|bulk|batch)$|^(update|edit|move|rename|merge|assign|patch)$/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const TEST_EMAIL_DOMAIN = /@example\.(com|org|net)$/i;
/** Keys that name objects: id, ids, listId, contact_ids, uuid… */
/**
 * The folder a list or campaign goes in: placement, not an object the request changes. It is skipped only where the
 * request is not about folders (a path with a folder segment names the folder as its target), and a parent is never
 * placement (a "parent" can be a live automation).
 */
const PLACEMENT_KEY = /^folder(_id|Id)$/;
const FOLDER_PATH = /folder/i;
const ID_KEY = /^(_?ids?|uuids?|[a-z][a-zA-Z0-9]*(Id|Ids|ID|IDs|Uuid)|[a-zA-Z][a-zA-Z0-9]*_(id|ids|uuid))$/;
const RECIPIENT_KEY = /^(to|cc|bcc|email_?to|emails?|recipients?|destinat\w*)$/i;
const SENDER_KEY = /^(sender|from|reply_?to|replyTo)$/i;
/** Keys that send to many people at once: a list, a segment, phones, "everyone". */
const AUDIENCE_KEY = /(list|segment)s?(_?ids?)?$|^(phones?|sms|mobile\w*|whatsapp|audience|recipients?_?type|send_?to_?all|all|everyone)$/i;

const ok: GuardDecision = { allow: true };

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

function parse(body?: string): unknown {
  if (!body) return undefined;
  try { return JSON.parse(body); } catch { /* not JSON */ }
  if (/^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(body.trim())) return Object.fromEntries(new URLSearchParams(body));
  return body;
}

/** Every primitive value in a body, as strings. */
function values(v: unknown, out: string[] = []): string[] {
  if (v === null || v === undefined) return out;
  if (typeof v === "object") Object.values(v as object).forEach((x) => values(x, out));
  else out.push(String(v));
  return out;
}

const segmentsOf = (u: URL) => u.pathname.split("/").filter(Boolean).map(decode);

/** A path segment that names one object: a number, a uuid or long id with digits, an email, an mc-test- name. */
const isIdSegment = (x: string) => /^\d+$/.test(x) || x.includes("@") || x.startsWith(TEST_PREFIX) || (x.length >= 8 && /\d/.test(x) && /^[\w.-]+$/.test(x));

/** The collection a request works on: its path without trailing ids and action words ("/contacts/lists/12/delete" → "/contacts/lists"). */
function collectionOf(segs: string[]): string {
  const s = [...segs];
  while (s.length && (isIdSegment(s[s.length - 1]) || ACTION_SEGMENT.test(s[s.length - 1]))) s.pop();
  return "/" + s.join("/");
}

/** Test data: an mc-test- value, or an email at example.com/.org/.net (mc-test-1@gmail.com is a real, deliverable address). */
const isTestValue = (x: string) => (x.includes("@") ? TEST_EMAIL_DOMAIN.test(x.trim()) : x.startsWith(TEST_PREFIX));

/** Values of id-like keys (and every email) anywhere in a JSON value. */
function idValues(v: unknown, skipPlacement = false, out: string[] = [], depth = 0): string[] {
  if (depth > 8 || v === null || v === undefined) return out;
  if (typeof v !== "object") { const x = String(v); for (const m of x.match(EMAIL) ?? []) out.push(m); return out; }
  if (Array.isArray(v)) { v.forEach((x) => idValues(x, skipPlacement, out, depth + 1)); return out; }
  for (const [k, x] of Object.entries(v)) {
    if (skipPlacement && PLACEMENT_KEY.test(k)) continue;
    if (ID_KEY.test(k)) for (const y of Array.isArray(x) ? x : [x]) { if (typeof y === "string" || typeof y === "number") out.push(...String(y).split(",").map((z) => z.trim()).filter(Boolean)); }
    else idValues(x, skipPlacement, out, depth + 1);
  }
  return out;
}

type Target = { value: string; collection?: string; inPath?: boolean };

/** Folder ids are placement unless the request is about folders. */
const skipsPlacement = (u: URL) => !segmentsOf(u).some((x) => FOLDER_PATH.test(x));

/**
 * The objects a request names: id segments of its path (each with the collection before it), id-like query values,
 * and the ids and emails in its body.
 */
function targetsOf(r: GuardRequest, u: URL): Target[] {
  const segs = segmentsOf(u);
  const out: Target[] = [];
  segs.forEach((x, i) => { if (isIdSegment(x)) out.push({ value: x, collection: collectionOf(segs.slice(0, i)), inPath: true }); });
  const coll = collectionOf(segs);
  const skip = skipsPlacement(u);
  const query = Object.fromEntries(u.searchParams);
  for (const v of idValues(query, skip)) out.push({ value: v, collection: coll });
  // Body ids count too, even when the path names an own object: "/folders/900/move {campaignIds:[11]}" moves real campaigns.
  for (const v of idValues(parse(r.body), skip)) out.push({ value: v, collection: coll });
  return out;
}

const recorded = (t: Target, host: string, s: GuardState) => s.owned.some((o) => o.host === host && o.id === t.value && o.collection === t.collection);

function isOwn(t: Target, host: string, s: GuardState): boolean {
  return isTestValue(t.value) || recorded(t, host, s);
}

/**
 * Every object the request names is the explorer's own, and at least one names the object itself: one it recorded,
 * or a test value in the path (/contacts/mc-test-a@example.com). A test value in the body is data, never the target.
 */
function onlyOwn(r: GuardRequest, u: URL, s: GuardState): boolean {
  const t = targetsOf(r, u);
  return t.length > 0 && t.every((x) => isOwn(x, u.host, s)) && t.some((x) => recorded(x, u.host, s) || (x.inPath === true && isTestValue(x.value)));
}

const objectKey = (host: string, collection: string | undefined, id: string) => `${host} ${collection ?? ""} ${id}`;

/** Emails under recipient keys (to, emailTo, recipients…), skipping the sender and reply-to. */
function recipients(v: unknown, out: string[] = [], under = false, depth = 0): string[] {
  if (depth > 8 || v === null || v === undefined) return out;
  if (typeof v !== "object") { if (under) for (const m of String(v).match(EMAIL) ?? []) out.push(m.toLowerCase()); return out; }
  if (Array.isArray(v)) { v.forEach((x) => recipients(x, out, under, depth + 1)); return out; }
  for (const [k, x] of Object.entries(v)) {
    if (SENDER_KEY.test(k)) continue;
    recipients(x, out, under || RECIPIENT_KEY.test(k), depth + 1);
  }
  return out;
}

function namesAudience(v: unknown, depth = 0): boolean {
  if (depth > 8 || !v || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.some((x) => namesAudience(x, depth + 1));
  return Object.entries(v).some(([k, x]) => (AUDIENCE_KEY.test(k) && x !== null && x !== false && !(Array.isArray(x) && x.length === 0)) || namesAudience(x, depth + 1));
}

function block(r: GuardRequest, s: GuardState, reason: string): GuardDecision {
  s.blocked.push({ method: r.method.toUpperCase(), url: r.url, reason });
  return { allow: false, reason };
}

type Kind = "read" | "create" | "change" | "destructive" | "send";

function isRead(method: string) { return method === "GET" || method === "HEAD" || method === "OPTIONS"; }

function isSend(method: string, u: URL, segs: string[]): boolean {
  if (isRead(method)) return segs.some((x) => /^(send\w*|schedule|dispatch|enviar)$/i.test(x));
  return SEND_PATH.test(u.pathname) || segs.some((x) => SEND_SEGMENT.test(x));
}

function decideSend(r: GuardRequest, u: URL, s: GuardState): GuardDecision {
  if (isRead(r.method.toUpperCase())) return block(r, s, "sending by a link or GET is blocked");
  if (!s.testEmail) return block(r, s, "sending is disabled: set TEST_EMAIL in .env to allow a test email to your own address");
  if (s.sends >= 1) return block(r, s, "only one test email per run");
  const pathIds = targetsOf({ ...r, body: undefined }, u).filter((t) => t.collection !== undefined && segmentsOf(u).includes(t.value));
  if (pathIds.some((t) => !isOwn(t, u.host, s))) return block(r, s, "send only from a campaign the explorer created");
  const body = parse(r.body);
  if (namesAudience(body)) return block(r, s, "sending to lists, segments or phones is blocked");
  const to = recipients(body);
  if (!to.length || to.some((e) => e !== s.testEmail)) return block(r, s, "sending is limited to a test email to TEST_EMAIL, alone");
  s.sends++;
  return ok;
}

function decide(r: GuardRequest, s: GuardState): GuardDecision {
  let u: URL;
  try { u = new URL(r.url); } catch { return block(r, s, "not a URL"); }
  if (!/^https?:$/.test(u.protocol)) return ok; // data:, blob:: nothing leaves the browser
  const method = r.method.toUpperCase();
  // 1. Other sites: they cannot change the user's data in this product, but the explorer never goes there
  //    (sibling products, payments), and only analytics may receive writes.
  if (registrableDomain(u.toString()) !== s.productDomain) {
    if (r.navigation) return block(r, s, `the explorer stays on ${s.productDomain}`);
    if (isRead(method) || ANALYTICS_HOST.test(u.hostname)) return ok;
    return block(r, s, `changes on another site (${u.hostname}) are blocked`);
  }
  const segs = segmentsOf(u);
  // 2. Sign-out, by any request; sign-out, billing and destructive pages, as page loads.
  if (segs.some((x) => SESSION_END.test(x))) return block(r, s, "sign-out is blocked");
  if (r.navigation && DENY_PAGE.test(decode(u.pathname + u.search))) return block(r, s, `${u.pathname} looks like sign-out, billing or a destructive page`);
  if (method === "OPTIONS") return ok; // a CORS preflight changes nothing; the request it announces is checked itself
  // 3. First-party telemetry hosts: safe methods, no destructive or send words.
  if (TELEMETRY_HOST.test(u.hostname) && ["GET", "HEAD", "POST"].includes(method) && !DESTRUCTIVE.test(u.pathname) && !isSend(method, u, segs)) return ok;
  const kind = kindOf(r, u, segs);
  switch (kind) {
    case "destructive": return onlyOwn(r, u, s) ? ok : block(r, s, "destructive request on an object the explorer did not create");
    case "send": return decideSend(r, u, s);
    case "read": return ok;
    case "change": return onlyOwn(r, u, s) ? ok : block(r, s, "change to an object the explorer did not create");
    case "create": {
      const vals = values(parse(r.body));
      if (!vals.some((x) => x.startsWith(TEST_PREFIX))) return block(r, s, `creates must use ${TEST_PREFIX} names`);
      const emails = vals.flatMap((x) => x.match(EMAIL) ?? []).map((e) => e.toLowerCase());
      if (emails.some((e) => !isTestValue(e) && e !== s.testEmail)) return block(r, s, "creates may hold only test emails (@example.com) or TEST_EMAIL");
      // A create may point only at the explorer's own objects: {"listId":55} would add to, or move into, a real one.
      const refs = idValues(parse(r.body), skipsPlacement(u)).filter((x) => !x.includes("@"));
      if (refs.some((x) => !isTestValue(x) && !s.owned.some((o) => o.host === u.host && o.id === x))) return block(r, s, "create that points at an object the explorer did not create");
      return ok;
    }
  }
}

/** What a first-party request does. A POST on a path naming an object is a change to it, unless it copies it. */
function kindOf(r: GuardRequest, u: URL, segs: string[]): Kind {
  const method = r.method.toUpperCase();
  if (method === "DELETE" || DESTRUCTIVE.test(decode(u.pathname))) return "destructive";
  if (isSend(method, u, segs)) return "send";
  if (isRead(method)) return "read";
  if (method !== "POST") return "change";
  if (segs.some((x) => CHANGE_SEGMENT.test(x))) return "change";
  if (segs.some((x) => READ_WORD.test(x))) return "read";
  const ids = segs.filter(isIdSegment);
  if (!ids.length) return "create";
  return COPY_SEGMENT.test(segs[segs.length - 1]) ? "create" : "change";
}

export function guardRequest(r: GuardRequest, s: GuardState): GuardDecision {
  try { return decide(r, s); } catch { return block(r, s, "could not check this request"); }
}

const CREATED_ID_KEY = /^(id|_id|uuid)$/i;

/** Ids of the created object: a top-level id, and ids of objects that hold an mc-test- value (never e.g. a folderId it points to). */
/** One wrapper an answer may put the new object in: {"data":{"id":1}}. */
const WRAPPER_KEY = /^(data|result|item|response|payload)$/;

/** "/lists" → list_id, listId, list_uuid: the only other key that names the new object. Never folder_id. */
function ownIdKey(collection: string): RegExp | undefined {
  const last = collection.split("/").filter(Boolean).pop()?.toLowerCase();
  if (!last || !/^[a-z][a-z0-9-]*$/.test(last)) return undefined;
  const stem = last.replace(/ies$/, "y").replace(/s$/, "").replace(/-/g, "_?");
  return new RegExp(`^${stem}(_?id|_?uuid)$`, "i");
}

function createdIdsIn(v: unknown, own: RegExp | undefined, top = true, out: string[] = [], wrapped = false): string[] {
  if (!v || typeof v !== "object") return out;
  if (Array.isArray(v)) { v.forEach((x) => createdIdsIn(x, own, false, out, true)); return out; }
  const entries = Object.entries(v);
  // {"data":{…}} as the whole answer is the new object; {"data":{…},"list":{…}} or a wrapper in a wrapper is not.
  const unwrap = top && !wrapped && entries.length === 1;
  const holdsTest = entries.some(([, x]) => typeof x === "string" && x.startsWith(TEST_PREFIX));
  for (const [k, x] of entries) {
    const idKey = CREATED_ID_KEY.test(k) || (own?.test(k) ?? false);
    if (idKey && (typeof x === "string" || typeof x === "number") && (top || holdsTest)) out.push(String(x));
    else if (x && typeof x === "object") createdIdsIn(x, own, unwrap && WRAPPER_KEY.test(k) && !Array.isArray(x), out, true);
  }
  return out;
}

/** Learn from an answer: ids the explorer's creates returned (with their collection), and which of its objects it deleted. */
export function noteResponse(r: GuardRequest, status: number, body: string | undefined, s: GuardState): void {
  try {
    if (status < 200 || status >= 400) return;
    const u = new URL(r.url);
    if (registrableDomain(u.toString()) !== s.productDomain) return;
    const segs = segmentsOf(u);
    const kind = kindOf(r, u, segs);
    if (kind === "destructive") {
      // Only the object the path ends on is gone: "/lists/124/contacts/remove" removes contacts, not list 124.
      const coll = collectionOf(segs);
      if (status < 300 && onlyOwn(r, u, s)) for (const t of targetsOf(r, u)) if (t.collection === coll) s.deletedIds.add(objectKey(u.host, t.collection, t.value));
      return;
    }
    if (kind !== "create" || guardRequest(r, { ...s, blocked: [] }).allow !== true) return;
    // A form post answered by a redirect made something we cannot see.
    if (status >= 300) { s.unknownCreates.push(`${r.method.toUpperCase()} ${u.host}${u.pathname}`); return; }
    let parsed: unknown;
    try { parsed = body ? JSON.parse(body) : undefined; } catch { parsed = undefined; }
    const collection = collectionOf(segs);
    // An id the request itself named (a source, a list it adds to, the folder it goes in) is never a new object.
    const named = new Set([...segs, ...u.searchParams.values(), ...values(parse(r.body))]);
    const ids = createdIdsIn(parsed, ownIdKey(collection)).filter((x) => !named.has(x));
    if (!ids.length) s.unknownCreates.push(`${r.method.toUpperCase()} ${u.host}${u.pathname}`);
    for (const id of ids) {
      s.createdIds.add(id);
      s.owned.push({ host: u.host, collection, id });
    }
  } catch { /* an answer we cannot read teaches nothing */ }
}

/** Ids the explorer created and has not deleted. */
export function leftovers(s: GuardState): string[] {
  const unknown = s.unknownCreates.map((x) => `an object created by ${x} (no id in the answer: check by hand)`);
  const left = s.owned.filter((o) => !s.deletedIds.has(objectKey(o.host, o.collection, o.id))).map((o) => o.id);
  return [...new Set(left), ...unknown];
}

const SEARCH_FIELD = /search|pesquis|busca|filtr|procur/i;

export function checkTypedText(text: string, field: { role: string; type?: string; name?: string; placeholder?: string }, s: GuardState): GuardDecision {
  if (field.role === "searchbox" || field.type === "search" || SEARCH_FIELD.test(field.name ?? "") || SEARCH_FIELD.test(field.placeholder ?? "")) return ok;
  if (s.testEmail && text.trim().toLowerCase() === s.testEmail) return ok;
  const emails = text.match(EMAIL) ?? [];
  if (text.startsWith(TEST_PREFIX) && emails.every((e) => isTestValue(e))) return ok;
  return { allow: false, reason: `type only ${TEST_PREFIX} values (emails: mc-test-…@example.com), TEST_EMAIL, or search terms` };
}
