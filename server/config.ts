import { resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";

const TWO_PART_SUFFIXES = new Set(["co.uk", "org.uk", "ac.uk", "com.br", "com.au", "com.mx", "co.jp", "co.nz", "com.ar", "co.in"]);

/** Product id = registrable domain label: https://www.brevo.com -> "brevo". */
export function productIdFromUrl(url: string): string {
  const withScheme = /^[a-z]+:\/\//i.test(url) ? url : `https://${url}`;
  const labels = new URL(withScheme).hostname.toLowerCase().split(".").filter(Boolean);
  if (labels.length < 2) return labels[0] ?? "";
  const lastTwo = labels.slice(-2).join(".");
  const suffixLen = TWO_PART_SUFFIXES.has(lastTwo) ? 2 : 1;
  return labels[labels.length - suffixLen - 1] ?? labels[0];
}

/** Registrable domain: https://app.brevo.com -> "brevo.com". */
export function registrableDomain(url: string): string {
  const withScheme = /^[a-z]+:\/\//i.test(url) ? url : `https://${url}`;
  const labels = new URL(withScheme).hostname.toLowerCase().split(".");
  const lastTwo = labels.slice(-2).join(".");
  const n = TWO_PART_SUFFIXES.has(lastTwo) ? 3 : 2;
  return labels.slice(-n).join(".");
}

export const ROOT = resolve(process.env.APP_ROOT ?? process.cwd());

export const paths = {
  data: resolve(ROOT, "data"),
  vault: resolve(ROOT, "data", "vault.enc"),
  users: resolve(ROOT, "data", "users.json"),
  activity: resolve(ROOT, "data", "activity.jsonl"),
  workspace: resolve(ROOT, "data", "workspace.json"),
  jobLog: (product: string) => resolve(ROOT, "data", `discovery-last-${product.replace(/[^a-z0-9-]/gi, "_")}.json`),
  catalog: (product: string) => resolve(ROOT, "catalog", product),
};

/** Minimal .env loader (no override of real env vars). */
/**
 * Loopback by default. Docker sets BIND_HOST=0.0.0.0 so the published port (bound to 127.0.0.1 on the host) reaches the
 * app. Not HOST: shells and CI images often export it as the machine's name, which would bind to the LAN.
 */
export function bindHost(env: NodeJS.ProcessEnv = process.env): string {
  return env.BIND_HOST?.trim() || "127.0.0.1";
}

export function loadEnv(file = resolve(ROOT, ".env")): void {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env) && m[2] !== "") process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

export const MODEL = () => process.env.MODEL || "claude-opus-5-5";

export function appSecret(): Buffer {
  const hex = process.env.APP_SECRET;
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) throw new Error("APP_SECRET missing or not 64 hex chars: run `npm run setup`");
  return Buffer.from(hex, "hex");
}
