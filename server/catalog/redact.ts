import type { Capture } from "./schema";

export const REDACTED = "[REDACTED]";
const SENSITIVE_HEADER = /^(cookie|set-cookie|authorization|proxy-authorization|api-key|x-api-key)$|csrf|xsrf|token|session|auth/i;
const SENSITIVE_KEY = /pass(word)?|secret|token|csrf|xsrf|session|api[-_]?key|^auth$|[_-]auth$|^auth[_-]|authorization|credential|cookie/i;
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const MIN_KNOWN_LEN = 6;

const PATTERNS: [string, RegExp][] = [
  ["brevo-api-key", /xkeysib-[a-f0-9]{20,}/i],
  ["brevo-smtp-key", /xsmtpsib-[a-f0-9]{20,}/i],
  ["anthropic-key", /sk-ant-[\w-]{20,}/],
  ["jwt", /eyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]{3,}/],
  ["bearer", /Bearer\s+[\w.~+/-]{20,}/],
];

type Ctx = { known: string[]; emails: Map<string, string> };

function scrubString(s: string, ctx: Ctx): string {
  let out = s;
  for (const k of ctx.known) if (k.length >= MIN_KNOWN_LEN && out.includes(k)) out = out.split(k).join(REDACTED);
  for (const [, re] of PATTERNS) out = out.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"), REDACTED);
  out = out.replace(EMAIL, (m, domain: string) => {
    if (/(^|\.)example\.(com|org|net)$/i.test(domain)) return m;
    const key = m.toLowerCase();
    if (!ctx.emails.has(key)) ctx.emails.set(key, `user-${ctx.emails.size + 1}@example.com`);
    return ctx.emails.get(key)!;
  });
  return out;
}

function walk(v: unknown, ctx: Ctx): unknown {
  if (typeof v === "string") return scrubString(v, ctx);
  if (Array.isArray(v)) return v.map((x) => walk(x, ctx));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = SENSITIVE_KEY.test(k) && x !== null && typeof x !== "object" ? REDACTED : walk(x, ctx);
    return out;
  }
  return v;
}

function scrubUrl(url: string, ctx: Ctx): string {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (SENSITIVE_KEY.test(k)) u.searchParams.set(k, REDACTED);
    u.pathname = scrubString(decodeURIComponent(u.pathname), ctx).split("/").map(encodeURIComponent).join("/").replace(/%5BREDACTED%5D/g, "%5BREDACTED%5D");
    const params = [...u.searchParams.entries()].map(([k, x]) => [k, x === REDACTED ? x : scrubString(x, ctx)]);
    u.search = new URLSearchParams(params).toString();
    return u.toString();
  } catch {
    return scrubString(url, ctx);
  }
}

const newCtx = (known: string[]): Ctx => ({ known: [...new Set(known)].sort((a, b) => b.length - a.length), emails: new Map() });

export const isSensitiveKey = (k: string) => SENSITIVE_KEY.test(k);

/** True when the string holds a known secret, a token pattern or a real (non-example) email. */
export function containsSecret(s: string, knownSecrets: string[]): boolean {
  return scrubString(s, newCtx(knownSecrets)) !== s;
}

/** Scrub known secrets, token patterns and real emails from every string, without key-based redaction (keeps a replay template usable). */
export function scrubStrings<T>(v: T, knownSecrets: string[]): T {
  const ctx = newCtx(knownSecrets);
  const go = (x: unknown): unknown =>
    typeof x === "string" ? scrubString(x, ctx) : Array.isArray(x) ? x.map(go) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, go(y)])) : x;
  return go(v) as T;
}

export function redactValue(v: unknown, knownSecrets: string[]): unknown {
  return walk(v, newCtx(knownSecrets));
}

export function redactHeaders(h: Record<string, string>, knownSecrets: string[], ctx = newCtx(knownSecrets)): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) out[k] = SENSITIVE_HEADER.test(k) ? REDACTED : scrubString(v, ctx);
  return out;
}

export function redactUrl(url: string, knownSecrets: string[]): string {
  return scrubUrl(url, newCtx(knownSecrets));
}

/** Redacted copy of a capture that is safe to commit. */
export function redactExchange(c: Capture, knownSecrets: string[]): Capture {
  const ctx = newCtx(knownSecrets);
  return {
    ...c,
    pageUrl: scrubUrl(c.pageUrl, ctx),
    request: {
      method: c.request.method,
      url: scrubUrl(c.request.url, ctx),
      headers: redactHeaders(c.request.headers, knownSecrets, ctx),
      ...(c.request.body !== undefined ? { body: walk(c.request.body, ctx) } : {}),
    },
    response: {
      status: c.response.status,
      contentType: c.response.contentType,
      ...(c.response.bodySample !== undefined ? { bodySample: walk(c.response.bodySample, ctx) } : {}),
    },
  };
}

/** Returns a description of each likely secret found in text. */
export function scanForSecrets(text: string, knownSecrets: string[]): string[] {
  const found: string[] = [];
  for (const [name, re] of PATTERNS) if (re.test(text)) found.push(name);
  for (const k of knownSecrets) if (k.length >= MIN_KNOWN_LEN && text.includes(k)) found.push(`known vault value (${k.length} chars)`);
  return found;
}

/** Cookies that carry preferences or analytics ids, not credentials. */
const PUBLIC_COOKIE = /^(locale|lang|language|i18n|country|currency|timezone|tz|theme|consent|cookie_?consent\w*|optanon\w*|_ga\w*|_gid|_gat\w*|_gcl\w*|_fbp|_hj\w*|ajs_\w+|intercom-\w+)$/i;

/** Vault values plus the individual cookie / localStorage values inside stored session JSON. */
/** Names that hold credentials: authToken, XSRF-TOKEN, sessionId, jwt, apiKey, refresh… */
const CREDENTIAL_NAME = /(token|auth|session|sess|sid|jwt|secret|key|csrf|xsrf|bearer|access|refresh|cred|passw|signature)/i;
/** Values that look like a credential whatever their name: a JWT, or a long unbroken run of letters and digits. */
const looksLikeToken = (v: string) =>
  /^eyJ[\w-]+\.[\w-]+\.[\w-]*$/.test(v) || (v.length >= 20 && !/\s/.test(v) && /[A-Za-z]/.test(v) && /\d/.test(v));

/**
 * The values to treat as secrets: each given value, plus, when it is a saved browser session, the session values that
 * are credentials. httpOnly cookies always count; other cookies and localStorage entries only with a credential-like
 * name or a token-like value. Plain UI state ("contacts", "dark-mode") is not a secret, and treating it as one would
 * redact ordinary words everywhere and turn them into session values inside paths.
 */
export function expandSecrets(values: string[]): string[] {
  const out = new Set<string>();
  for (const v of values) {
    out.add(v);
    try {
      const j = JSON.parse(v);
      for (const c of j?.cookies ?? []) {
        if (typeof c.value !== "string" || PUBLIC_COOKIE.test(String(c.name))) continue;
        if (c.httpOnly || CREDENTIAL_NAME.test(String(c.name)) || looksLikeToken(c.value)) out.add(c.value);
      }
      for (const o of j?.origins ?? []) for (const x of o.localStorage ?? []) {
        if (typeof x.value === "string" && (CREDENTIAL_NAME.test(String(x.name)) || looksLikeToken(x.value))) out.add(x.value);
      }
    } catch { /* not JSON */ }
  }
  return [...out].filter((s) => s.length >= 6);
}
