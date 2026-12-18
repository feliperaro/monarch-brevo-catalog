import type { JSONSchema7, JSONSchema7TypeName } from "json-schema";
import { registrableDomain } from "../config";

export type RawExchange = {
  at: string; pageUrl: string; method: string; url: string;
  requestHeaders: Record<string, string>; requestBody?: string;
  status: number; responseHeaders: Record<string, string>; responseBody?: string; resourceType: string;
};

export type Cluster = {
  key: string; method: string; origin: string; pathTemplate: string; queryKeys: string[];
  samples: RawExchange[]; bodySchema?: JSONSchema7; responseSchema?: JSONSchema7;
};

const NON_API_TYPES = /text\/html|javascript|text\/css|^image\/|^font\/|^video\/|^audio\/|octet-stream/i;
const header = (h: Record<string, string>, name: string) => Object.entries(h).find(([k]) => k.toLowerCase() === name)?.[1] ?? "";

/** First-party XHR/fetch calls that look like API traffic (not pages, assets, telemetry, aborted requests). */
/** The methods a catalog binding can replay; HEAD, OPTIONS and the like are never business actions. */
const REPLAYABLE = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

export function isApiExchange(e: RawExchange, appOrigin: string): boolean {
  if (!["xhr", "fetch"].includes(e.resourceType)) return false;
  if (!REPLAYABLE.has(e.method.toUpperCase())) return false;
  if (!e.status) return false;
  let u: URL;
  try { u = new URL(e.url); } catch { return false; }
  if (registrableDomain(u.toString()) !== registrableDomain(appOrigin)) return false;
  if (/\.(js|css|png|jpe?g|gif|svg|woff2?|ico|map)$/i.test(u.pathname)) return false;
  const ct = header(e.responseHeaders, "content-type");
  if (ct && NON_API_TYPES.test(ct)) return false;
  return true;
}

/** decodeURIComponent that leaves malformed input (e.g. "caf%E9") as it is instead of throwing. */
export function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

const ID_SEGMENT = [
  /^\d+$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^(?=.*\d)[0-9a-zA-Z_-]{16,}$/,
  /^[0-9a-f]{24}$/i, // mongo ObjectId
];

export function templatizePath(path: string): string {
  const segs = path.split("/").filter((s, i, a) => s !== "" || i === 0 || i < a.length - 1);
  const out = segs.map((s) => (s && ID_SEGMENT.some((re) => re.test(safeDecode(s))) ? "{id}" : s)).join("/");
  return out.length > 1 ? out.replace(/\/$/, "") : out || "/";
}

function parseBody(text?: string, contentType = ""): unknown {
  if (text === undefined || text === "") return undefined;
  if (/json/i.test(contentType) || /^\s*[[{]/.test(text)) {
    try { return JSON.parse(text); } catch { /* fallthrough */ }
  }
  if (/x-www-form-urlencoded/i.test(contentType)) return Object.fromEntries(new URLSearchParams(text));
  return text;
}

export function parsedRequestBody(e: RawExchange): unknown {
  return parseBody(e.requestBody, header(e.requestHeaders, "content-type"));
}
export function parsedResponseBody(e: RawExchange): unknown {
  return parseBody(e.responseBody, header(e.responseHeaders, "content-type"));
}

function typeOf(v: unknown): JSONSchema7TypeName {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v as JSONSchema7TypeName;
}

/** Infer a JSON Schema that every sample satisfies. Object keys present in all samples are required. */
export function inferSchema(values: unknown[], depth = 0): JSONSchema7 {
  if (values.length === 0) return {};
  const types = new Set(values.map(typeOf));
  if (types.has("integer") && types.has("number")) types.delete("integer");
  const out: JSONSchema7 = { type: types.size === 1 ? [...types][0] : [...types].sort((a, b) => (a === "null" ? 1 : b === "null" ? -1 : 0)) };
  if (depth > 6) return out;
  const objs = values.filter((v) => typeOf(v) === "object") as Record<string, unknown>[];
  if (objs.length) {
    const keys = [...new Set(objs.flatMap(Object.keys))];
    out.properties = Object.fromEntries(keys.map((k) => [k, inferSchema(objs.filter((o) => k in o).map((o) => o[k]), depth + 1)]));
    const req = keys.filter((k) => objs.every((o) => k in o));
    if (req.length) out.required = req;
  }
  const arrs = values.filter(Array.isArray) as unknown[][];
  if (arrs.length) out.items = inferSchema(arrs.flat().slice(0, 50), depth + 1);
  return out;
}

export function clusterExchanges(es: RawExchange[], appOrigin: string): Cluster[] {
  const map = new Map<string, Cluster>();
  for (const e of es) {
    if (!isApiExchange(e, appOrigin)) continue;
    const u = new URL(e.url);
    const pathTemplate = templatizePath(u.pathname);
    const method = e.method.toUpperCase();
    const key = `${method} ${u.origin}${pathTemplate}`;
    let c = map.get(key);
    if (!c) map.set(key, (c = { key, method, origin: u.origin, pathTemplate, queryKeys: [], samples: [] }));
    c.samples.push(e);
    for (const k of u.searchParams.keys()) if (!c.queryKeys.includes(k)) c.queryKeys.push(k);
  }
  for (const c of map.values()) {
    const bodies = c.samples.map(parsedRequestBody).filter((b) => b !== undefined);
    if (bodies.length) c.bodySchema = inferSchema(bodies);
    const resps = c.samples.map(parsedResponseBody).filter((b) => b !== undefined);
    if (resps.length) c.responseSchema = inferSchema(resps.slice(0, 10));
    c.queryKeys.sort();
  }
  return [...map.values()];
}
