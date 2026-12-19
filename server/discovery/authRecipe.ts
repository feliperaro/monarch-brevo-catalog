import type { BodySecret, HeaderRecipe, ParamMapping, UrlSecret, ValueSource } from "../catalog/schema";
import { containsSecret, isSensitiveKey } from "../catalog/redact";
import type { StorageState } from "../connect/session";
import { refs } from "../connect/session";
import { safeDecode, type RawExchange } from "./normalize";

/** Headers the HTTP client manages itself or that only describe the browser. */
const DROP = /^(cookie|host|content-length|user-agent|accept-encoding|accept-language|connection|origin|referer|priority|pragma|cache-control|dnt|te|upgrade-insecure-requests)$|^sec-|^:/i;
const SECRETISH_NAME = /token|csrf|xsrf|auth|session|signature|nonce|key/i;
/** Headers that name the signed-in account (x-account-id, x-sib-client-id…): account data, never a catalog constant. */
const ACCOUNT_ID_NAME = /(^|[-_])(account|client|customer|tenant|org|organi[sz]ation|user|workspace|company|member)[-_]?(id|uuid)$/i;
const PLACEHOLDER = /^<[^<>]+>$/;

function looksSecret(v: string): boolean {
  if (v.length < 20) return false;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter((re) => re.test(v)).length;
  return classes >= 2 && !/\s/.test(v) && !/^(application|text|multipart)\//.test(v);
}

/** The session cookie a captured value mirrors (double-submit CSRF and similar), if any. */
function mirroredCookie(ss: StorageState, v: string) {
  return v.length >= 6 ? ss.cookies.find((c) => c.value === v || safeDecode(c.value) === v) : undefined;
}

/** The localStorage item a captured value mirrors, as is or after a short scheme prefix ("Bearer <token>"). */
function mirroredLocalStorage(ss: StorageState, v: string): ValueSource | undefined {
  for (const o of ss.origins ?? []) for (const it of o.localStorage ?? []) {
    if (typeof it.value !== "string" || it.value.length < 8) continue;
    if (v === it.value) return { kind: "localStorage", origin: o.origin, key: it.name };
    const prefix = v.slice(0, v.length - it.value.length);
    if (v.endsWith(it.value) && /^[A-Za-z]{2,12} $/.test(prefix)) return { kind: "localStorage", origin: o.origin, key: it.name, prefix };
  }
  return undefined;
}

/** Read the value from the session at replay time when it mirrors a cookie or a localStorage item; otherwise keep it in the vault under `ref`. */
function sourceFor(v: string, ss: StorageState, ref: string, vaultValues: Record<string, string>): ValueSource {
  const cookie = mirroredCookie(ss, v);
  if (cookie) return { kind: "cookie", cookie: cookie.name };
  const ls = mirroredLocalStorage(ss, v);
  if (ls) return ls;
  vaultValues[ref] = v;
  return { kind: "vault", ref };
}

/**
 * Learn how to rebuild a captured request's headers at replay time:
 * - cookie: value equals a session cookie (double-submit CSRF) → read the cookie at replay
 * - localStorage: value equals a localStorage item, maybe after "Bearer " → read it from the stored session at replay
 * - vault: secret-looking value, an account id header, or one that holds a session value / real email → stored encrypted, injected at replay
 * - static: everything else (accept, content-type, app version headers)
 * Vault refs are per endpoint (captureKey), so two backends' tokens under one header name never overwrite each other.
 */
export function headerRecipes(samples: RawExchange[], ss: StorageState, product: string, captureKey: string, known: string[]): { recipes: HeaderRecipe[]; vaultValues: Record<string, string> } {
  const latest = new Map<string, string>();
  for (const s of samples) for (const [k, v] of Object.entries(s.requestHeaders)) latest.set(k.toLowerCase(), v);
  const recipes: HeaderRecipe[] = [];
  const vaultValues: Record<string, string> = {};
  for (const [name, value] of latest) {
    if (DROP.test(name)) continue;
    if (mirroredCookie(ss, value) || mirroredLocalStorage(ss, value) || SECRETISH_NAME.test(name) || ACCOUNT_ID_NAME.test(name) || looksSecret(value) || containsSecret(value, known)) {
      recipes.push({ name, source: sourceFor(value, ss, refs.sessionHeader(product, captureKey, name), vaultValues) });
    } else recipes.push({ name, source: { kind: "static", value } });
  }
  let origin: string | undefined;
  try { origin = samples[0] ? new URL(samples[0].pageUrl).origin : undefined; } catch { /* no page url */ }
  if (origin) {
    recipes.push({ name: "origin", source: { kind: "static", value: origin } });
    recipes.push({ name: "referer", source: { kind: "static", value: origin + "/" } });
  }
  return { recipes, vaultValues };
}

const escPtr = (k: string) => k.replace(/~/g, "~0").replace(/\//g, "~1");

/**
 * Move session-derived string fields out of a captured body template: secret keys (csrfToken, nonce, sessionId…)
 * and any value holding a session value or a real email. Each becomes a recipe: a cookie when the value mirrors one,
 * otherwise a vault entry. The template keeps none of them (array items become null and are filled at replay).
 */
export function bodySecretRecipes(template: unknown, ss: StorageState, product: string, captureKey: string, known: string[]): { template: unknown; bodySecrets: BodySecret[]; vaultValues: Record<string, string> } {
  const out = structuredClone(template);
  const bodySecrets: BodySecret[] = [];
  const vaultValues: Record<string, string> = {};
  const secret = (k: string | null, v: unknown): v is string =>
    typeof v === "string" && v !== "" && !PLACEHOLDER.test(v) && ((k !== null && isSensitiveKey(k)) || containsSecret(v, known));
  const take = (ptr: string, v: string) => bodySecrets.push({ pointer: ptr, source: sourceFor(v, ss, refs.sessionBody(product, captureKey, ptr), vaultValues) });
  const visit = (node: unknown, path: string) => {
    if (Array.isArray(node)) {
      node.forEach((x, i) => {
        const ptr = `${path}/${i}`;
        if (secret(null, x)) { take(ptr, x); node[i] = null; } else visit(x, ptr);
      });
    } else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        const ptr = `${path}/${escPtr(k)}`;
        if (secret(k, v)) { take(ptr, v); delete (node as Record<string, unknown>)[k]; } else visit(v, ptr);
      }
    }
  };
  visit(out, "");
  return { template: out, bodySecrets, vaultValues };
}

/**
 * Same for the URL: path segments that hold a session value or real email become `{_sN}` placeholders, and query
 * constants under a secret key or holding such a value leave the query template. Both are rebuilt at replay.
 */
export function urlSecretRecipes(
  b: { pathTemplate: string; queryTemplate?: Record<string, string>; params: ParamMapping[] },
  latestUrl: string | undefined, ss: StorageState, product: string, captureKey: string, known: string[],
): { pathTemplate: string; queryTemplate?: Record<string, string>; urlSecrets: UrlSecret[]; vaultValues: Record<string, string> } {
  const urlSecrets: UrlSecret[] = [];
  const vaultValues: Record<string, string> = {};
  let n = 0;
  const pathTemplate = b.pathTemplate.split("/").map((seg) => {
    if (!seg || /^\{[^}]+\}$/.test(seg)) return seg;
    const v = safeDecode(seg);
    if (!containsSecret(v, known)) return seg;
    const key = `_s${++n}`;
    urlSecrets.push({ in: "path", key, source: sourceFor(v, ss, refs.sessionUrl(product, captureKey, `path:${key}`), vaultValues) });
    return `{${key}}`;
  }).join("/");

  const queryTemplate = { ...(b.queryTemplate ?? {}) };
  const mapped = new Set(b.params.filter((p) => p.in === "query").map((p) => p.pointer));
  let search: URLSearchParams | undefined;
  try { search = latestUrl ? new URL(latestUrl).searchParams : undefined; } catch { /* unparsable */ }
  for (const [k, v] of search ?? []) {
    if (mapped.has(k) || !v || urlSecrets.some((s) => s.in === "query" && s.key === k)) continue;
    if (isSensitiveKey(k) || containsSecret(v, known)) {
      delete queryTemplate[k];
      urlSecrets.push({ in: "query", key: k, source: sourceFor(v, ss, refs.sessionUrl(product, captureKey, `query:${k}`), vaultValues) });
    }
  }
  return { pathTemplate, ...(Object.keys(queryTemplate).length ? { queryTemplate } : {}), urlSecrets, vaultValues };
}
