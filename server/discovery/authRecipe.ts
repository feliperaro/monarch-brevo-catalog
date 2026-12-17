import type { HeaderRecipe } from "../catalog/schema";
import type { StorageState } from "../connect/session";
import { refs } from "../connect/session";
import type { RawExchange } from "./normalize";

/** Headers the HTTP client manages itself or that only describe the browser. */
const DROP = /^(cookie|host|content-length|user-agent|accept-encoding|accept-language|connection|origin|referer|priority|pragma|cache-control|dnt|te|upgrade-insecure-requests)$|^sec-|^:/i;
const SECRETISH_NAME = /token|csrf|xsrf|auth|session|signature|nonce|key/i;

function looksSecret(v: string): boolean {
  if (v.length < 20) return false;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter((re) => re.test(v)).length;
  return classes >= 2 && !/\s/.test(v) && !/^(application|text|multipart)\//.test(v);
}

/**
 * Learn how to rebuild a captured request's headers at replay time:
 * - cookie: value equals a session cookie (double-submit CSRF) → read the cookie at replay
 * - vault: secret-looking value not derivable from cookies → stored encrypted, injected at replay
 * - static: everything else (accept, content-type, app version headers)
 */
export function headerRecipes(samples: RawExchange[], ss: StorageState, product: string): { recipes: HeaderRecipe[]; vaultValues: Record<string, string> } {
  const latest = new Map<string, string>();
  for (const s of samples) for (const [k, v] of Object.entries(s.requestHeaders)) latest.set(k.toLowerCase(), v);
  const recipes: HeaderRecipe[] = [];
  const vaultValues: Record<string, string> = {};
  for (const [name, value] of latest) {
    if (DROP.test(name)) continue;
    const cookie = ss.cookies.find((c) => c.value === value || (value.length >= 8 && decodeURIComponent(c.value) === value));
    if (cookie && value.length >= 6) recipes.push({ name, source: { kind: "cookie", cookie: cookie.name } });
    else if (SECRETISH_NAME.test(name) || looksSecret(value)) {
      const ref = refs.sessionHeader(product, name);
      vaultValues[ref] = value;
      recipes.push({ name, source: { kind: "vault", ref } });
    } else recipes.push({ name, source: { kind: "static", value } });
  }
  const origin = samples[0] ? new URL(samples[0].pageUrl).origin : undefined;
  if (origin) {
    recipes.push({ name: "origin", source: { kind: "static", value: origin } });
    recipes.push({ name: "referer", source: { kind: "static", value: origin + "/" } });
  }
  return { recipes, vaultValues };
}
