/**
 * Finds a web app's internal API hosts by reading its public JavaScript: no login, no browser.
 * The TypeScript twin of python/src/brevo_catalog/js_discovery.py (same regexes, same js-discovery.json shape): the app
 * runs this one inside the discovery job so the reviewer can follow it live; the Python CLI runs the other.
 */
import type { Action } from "../catalog/schema";
import { registrableDomain } from "../config";

const SCRIPT = /(?:src|href)="([^"]+\.js(?:\?[^"]*)?)"/g;
// webpack: "prefix"+(id or expr)+"."+{id:"hash",...}[e]+".js"
const CHUNKMAP = /"([A-Za-z0-9_./-]*)"\s*\+\s*(?:\([^)]{0,80}\)|\w+)\s*\+\s*"([.-])"\s*\+\s*\{((?:[\w"]+:"[0-9a-f]{4,32}",?)+)\}\[\w+\]\s*\+\s*"(\.js)"/g;
const PAIR = /"?(\w+)"?:"([0-9a-f]+)"/g;
const API_WORDS = /api|backend|service|engine|http|functions/;
const REMOTE = /https:\/\/[a-z0-9.-]+\/[A-Za-z0-9_./-]*(?:remoteEntry|Container)[A-Za-z0-9_.-]*\.js/g;

const uniq = (xs: string[]) => [...new Set(xs)];

/** Every .js the page loads, absolute, in page order. */
export function scriptUrls(html: string, pageUrl: string): string[] {
  return uniq([...html.matchAll(SCRIPT)].map((m) => new URL(m[1], pageUrl).toString()));
}

/** The lazy chunks a webpack runtime can load, resolved next to the file that declares them. */
export function chunkUrls(js: string, jsUrl: string): string[] {
  const base = jsUrl.slice(0, jsUrl.lastIndexOf("/") + 1);
  return uniq([...js.matchAll(CHUNKMAP)].flatMap(([, prefix, sep, body, ext]) =>
    [...body.matchAll(PAIR)].map(([, id, hash]) => base + prefix + id + sep + hash + ext)));
}

/** API-looking hosts on the product's domain that this text mentions (1 each: counts add up per file). */
export function internalHosts(text: string, domain: string): Record<string, number> {
  const pat = new RegExp(String.raw`(?:https?:)?//([a-z0-9-]+(?:\.[a-z0-9-]+)*\.` + domain.replace(/\./g, "\\.") + String.raw`)\b`, "g");
  const hosts = uniq([...text.matchAll(pat)].map((m) => m[1])).sort().filter((h) => API_WORDS.test(h.split(".")[0]));
  return Object.fromEntries(hosts.map((h) => [h, 1]));
}

export type JsRead = { start: string; files: number; hosts: Record<string, number> };

/**
 * Breadth-first over the shell's scripts and their chunks. hosts = how many files mention each API host; failed = files
 * that could not be fetched. Throws when the start page itself cannot be fetched: zero hosts would then mean nothing.
 */
export async function readPublicJs(startUrl: string, fetchText: (u: string) => Promise<string>,
  opts: { maxFiles?: number; signal?: AbortSignal; onFile?: (url: string, n: number) => void }): Promise<JsRead & { failed: string[] }> {
  const max = opts.maxFiles ?? 300;
  const domain = registrableDomain(startUrl);
  const queue = [startUrl], seen = new Set(queue);
  const hosts: Record<string, number> = {};
  const failed: string[] = [];
  let files = 0;
  while (queue.length && files < max) {
    if (opts.signal?.aborted) throw new Error("cancelled");
    const url = queue.shift()!;
    let text = "";
    try { text = await fetchText(url); } catch (e) {
      if (url === startUrl) throw new Error(`Could not read the app's start page ${startUrl} (${(e as Error).message}). The JavaScript read needs it; check the network and run discovery again. The last js-discovery.json was kept.`);
      failed.push(url);
    }
    files++;
    opts.onFile?.(url, files);
    for (const h of Object.keys(internalHosts(text, domain))) hosts[h] = (hosts[h] ?? 0) + 1;
    const found = url === startUrl ? scriptUrls(text, url) : [...chunkUrls(text, url), ...(text.match(REMOTE) ?? [])];
    for (const u of found) if (!seen.has(u)) { seen.add(u); queue.push(u); }
  }
  const sorted = Object.entries(hosts).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  return { start: startUrl, files, hosts: Object.fromEntries(sorted), failed };
}

/** For each private action: the call it makes, and whether its host is named in the public JS. */
export function crosscheck(actions: Action[], hosts: Record<string, number>): { id: string; call: string; hostInPublicJs: boolean }[] {
  return actions.flatMap((a) => {
    const b = a.bindings.find((x) => x.kind === "private");
    if (!b || b.kind !== "private") return [];
    return [{ id: a.id, call: `${b.method} ${b.baseUrl}${b.pathTemplate}`, hostInPublicJs: new URL(b.baseUrl).hostname in hosts }];
  });
}

/** Where the app shell lives: the origin a sign-in saved, else app.<the product's domain>. */
export function appShellUrl(productUrl: string, appOrigin?: string): string {
  return appOrigin ? new URL("/", appOrigin).toString() : `https://app.${registrableDomain(productUrl)}/`;
}
