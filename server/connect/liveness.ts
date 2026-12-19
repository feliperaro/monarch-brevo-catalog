import type { Action } from "../catalog/schema";
import type { ExecResult } from "../exec/executor";

/** alive: true = the app accepted the session; false = it answered with a login page or 401/403; null = could not tell. */
export type Liveness = { alive: boolean | null; checkedAt: string; via?: string; reason?: string };

/** The cheapest call that proves a session: a private GET that needs no input (no required params, no path ids). */
export function pickProbeAction(actions: Action[]): Action | undefined {
  return actions.find((a) => a.bindings.some((b) =>
    b.kind === "private" && b.method === "GET" && !b.pathTemplate.includes("{") && !(b.inputSchema?.required?.length)));
}

/**
 * Asks the product whether the saved web session still works, at most once per TTL for the same session.
 * `stamp` identifies the saved session (a new login gets a new stamp and is probed at once).
 */
export function sessionProbe(opts: { exec: (a: Action, product: string) => Promise<ExecResult>; ttlMs?: number; now?: () => number }) {
  const ttl = opts.ttlMs ?? 60_000;
  const now = opts.now ?? Date.now;
  const cache = new Map<string, { stamp: string; at: number; value: Liveness }>();
  /** A check already on its way: callers that arrive meanwhile wait for it instead of calling the product again. */
  const inflight = new Map<string, { stamp: string; p: Promise<Liveness> }>();
  const run = async (product: string, stamp: string, actions: Action[]): Promise<Liveness> => {
      const a = pickProbeAction(actions);
      const checkedAt = new Date(now()).toISOString();
      let value: Liveness;
      if (!a) value = { alive: null, checkedAt, reason: "no private read action in the catalog to test the session with" };
      else {
        const r = await opts.exec(a, product).catch((e) => ({ ok: false, error: { code: "NETWORK", message: String(e) } }) as unknown as ExecResult);
        value = r.ok ? { alive: true, checkedAt, via: a.id }
          : r.error?.code === "SESSION_EXPIRED" ? { alive: false, checkedAt, via: a.id, reason: "the app rejected the saved session" }
          : { alive: null, checkedAt, via: a.id, reason: r.error?.message ?? `HTTP ${r.status}` };
      }
      cache.set(product, { stamp, at: now(), value });
      return value;
  };
  return {
    async check(product: string, stamp: string, actions: Action[]): Promise<Liveness> {
      const hit = cache.get(product);
      if (hit && hit.stamp === stamp && now() - hit.at < ttl) return hit.value;
      const going = inflight.get(product);
      if (going && going.stamp === stamp) return going.p;
      const p = run(product, stamp, actions).finally(() => { if (inflight.get(product)?.p === p) inflight.delete(product); });
      inflight.set(product, { stamp, p });
      return p;
    },
    forget(product: string) { cache.delete(product); },
  };
}

/** The address in an "unrecognised IP address <ip>" refusal (Brevo's Authorised IPs check), IPv6 or IPv4. */
export function blockedIp(message: string): string | undefined {
  if (!/unrecogni[sz]ed IP/i.test(message)) return undefined;
  const m = message.match(/IP(?: address)?\s+([0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}|\d{1,3}(?:\.\d{1,3}){3})/i);
  return m?.[1];
}

export type KeyCheck = { ok: boolean | null; checkedAt: string; via?: string; ip?: string; reason?: string };

/** The cheapest call that proves an API key: a public GET that needs no input. */
export function pickPublicProbe(actions: Action[]): Action | undefined {
  return actions.find((a) => a.bindings.some((b) =>
    b.kind === "public" && b.method === "GET" && !b.pathTemplate.includes("{") && !(b.inputSchema?.required?.length)));
}

/** Asks the product whether the saved API key works from this machine, cached per key like the session probe. */
export function apiKeyProbe(opts: { exec: (a: Action, product: string) => Promise<ExecResult>; ttlMs?: number; now?: () => number }) {
  const ttl = opts.ttlMs ?? 60_000;
  const now = opts.now ?? Date.now;
  const cache = new Map<string, { stamp: string; at: number; value: KeyCheck }>();
  const inflight = new Map<string, { stamp: string; p: Promise<KeyCheck> }>();
  const run = async (product: string, stamp: string, actions: Action[]): Promise<KeyCheck> => {
    const a = pickPublicProbe(actions);
    const checkedAt = new Date(now()).toISOString();
    let value: KeyCheck;
    if (!a) value = { ok: null, checkedAt, reason: "no public read action in the catalog to test the key with" };
    else {
      const r = await opts.exec(a, product).catch((e) => ({ ok: false, status: 0, error: { code: "NETWORK", message: String(e) } }) as unknown as ExecResult);
      const ip = r.error ? ((r.error.details as { ip?: string } | undefined)?.ip ?? blockedIp(r.error.message)) : undefined;
      value = r.ok ? { ok: true, checkedAt, via: a.id }
        : r.error?.code === "AUTH" ? { ok: false, checkedAt, via: a.id, ...(ip ? { ip } : {}), reason: r.error.message }
        : { ok: null, checkedAt, via: a.id, reason: r.error?.message ?? `HTTP ${r.status}` };
    }
    cache.set(product, { stamp, at: now(), value });
    return value;
  };
  return {
    async check(product: string, stamp: string, actions: Action[]): Promise<KeyCheck> {
      const hit = cache.get(product);
      if (hit && hit.stamp === stamp && now() - hit.at < ttl) return hit.value;
      const going = inflight.get(product);
      if (going && going.stamp === stamp) return going.p;
      const p = run(product, stamp, actions).finally(() => { if (inflight.get(product)?.p === p) inflight.delete(product); });
      inflight.set(product, { stamp, p });
      return p;
    },
    forget(product: string) { cache.delete(product); },
  };
}
