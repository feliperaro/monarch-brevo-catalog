import YAML from "yaml";
import type { JSONSchema7 } from "json-schema";
import type { Action, Binding, ParamMapping, Verb } from "../catalog/schema";
import { registrableDomain } from "../config";

export type OpenAPIDoc = {
  openapi?: string; swagger?: string;
  servers?: { url: string }[];
  paths: Record<string, Record<string, any>>;
  components?: { schemas?: Record<string, any>; securitySchemes?: Record<string, any> };
  security?: Record<string, string[]>[];
};

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const MAX_DEPTH = 5;

/** Inline local $refs and allOf; cut cycles and deep nesting to a plain object. */
function resolveSchema(doc: OpenAPIDoc, s: any, depth = 0, seen: string[] = []): JSONSchema7 {
  if (!s || typeof s !== "object") return {};
  if (s.$ref) {
    const ref: string = s.$ref;
    if (!ref.startsWith("#/") || seen.includes(ref) || depth > MAX_DEPTH) return { type: "object", description: s.description };
    const target = ref.slice(2).split("/").reduce((o: any, k) => o?.[k.replace(/~1/g, "/").replace(/~0/g, "~")], doc);
    return resolveSchema(doc, { ...target, ...(s.description ? { description: s.description } : {}) }, depth + 1, [...seen, ref]);
  }
  if (depth > MAX_DEPTH) return { type: s.type ?? "object", ...(s.description ? { description: s.description } : {}) };
  const out: any = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === "allOf") continue;
    if (k === "properties") out.properties = Object.fromEntries(Object.entries(v as any).map(([pk, pv]) => [pk, resolveSchema(doc, pv, depth + 1, seen)]));
    else if (k === "items" || k === "additionalProperties") out[k] = typeof v === "object" ? resolveSchema(doc, v, depth + 1, seen) : v;
    else if (k === "oneOf" || k === "anyOf") {
      const vs = (v as any[]).map((x) => resolveSchema(doc, x, depth + 1, seen)).filter((x) => Object.keys(x).some((kk) => kk !== "description"));
      if (vs.length) out[k] = vs;
    } else if (!["example", "examples", "xml", "x-fern-examples"].includes(k)) out[k] = v;
  }
  if (Array.isArray(s.allOf)) {
    for (const part of s.allOf.map((x: any) => resolveSchema(doc, x, depth + 1, seen))) {
      out.type ??= part.type;
      if (part.properties) out.properties = { ...(out.properties ?? {}), ...part.properties };
      if (part.required) out.required = [...new Set([...(out.required ?? []), ...part.required])];
      if (!out.description && part.description) out.description = part.description;
    }
  }
  return out;
}

export function verbFor(method: string, path: string, summary: string): Verb {
  const m = method.toUpperCase();
  if (m === "GET") return "read";
  if (m === "DELETE") return "delete";
  // Many APIs delete through POST (/smtp/deleteHardbounces, /batch/delete, /contacts/remove): the wording decides, so they need approval.
  if (/delete|remove|unlink|purge/i.test(`${path} ${summary}`)) return "delete";
  if (m === "PUT" || m === "PATCH") return "update";
  if (/\bsend\b|\/send(\b|\/|$)|sendNow|\/email$/i.test(`${path} ${summary}`) && /send/i.test(`${path} ${summary}`)) return "send";
  return "create";
}

const humanize = (id: string) => id.replace(/^[a-z]+_/i, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

export function apiKeySchemes(spec: OpenAPIDoc): { header: string; description?: string }[] {
  return Object.values(spec.components?.securitySchemes ?? {})
    .filter((s: any) => s.type === "apiKey" && s.in === "header")
    .map((s: any) => ({ header: s.name, ...(s.description ? { description: s.description } : {}) }));
}

export function openApiToActions(spec: OpenAPIDoc, opts: { product: string; docsBase?: string }): Action[] {
  const baseUrl = (spec.servers?.[0]?.url ?? "").replace(/\/$/, "");
  const header = apiKeySchemes(spec)[0]?.header ?? "api-key";
  const actions: Action[] = [];
  const used = new Set<string>();
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      const resource = path.split("/").filter(Boolean)[0] ?? "root";
      const operationId: string = op.operationId ?? `${method}${path.replace(/[^a-zA-Z0-9]+/g, "_")}`;
      const [prefix, rest] = operationId.includes("_") ? [operationId.slice(0, operationId.indexOf("_")), operationId.slice(operationId.indexOf("_") + 1)] : [resource, operationId];
      let id = `${prefix}.${rest}`;
      if (used.has(id)) id = `${id}.${method}`;
      used.add(id);

      const properties: Record<string, JSONSchema7> = {};
      const required: string[] = [];
      const params: ParamMapping[] = [];
      // Path-level parameters apply to every operation; an operation-level one with the same name and location overrides it.
      const merged = new Map<string, any>();
      for (const p of [...(item.parameters ?? []), ...(op.parameters ?? [])].map((x: any) => (x.$ref ? resolveSchema(spec, x) : x)) as any[]) merged.set(`${p.in} ${p.name}`, p);
      for (const p of merged.values()) {
        if (p.in !== "path" && p.in !== "query") continue;
        properties[p.name] = { ...resolveSchema(spec, p.schema ?? { type: "string" }), ...(p.description ? { description: p.description } : {}) };
        if ((p.required || p.in === "path") && !required.includes(p.name)) required.push(p.name);
        if (!params.some((x) => x.name === p.name)) params.push({ name: p.name, in: p.in, pointer: p.name });
      }

      let contentType: Binding["contentType"];
      const content = op.requestBody?.content ?? {};
      const media = content["application/json"] ? "application/json" : Object.keys(content)[0];
      if (media) {
        contentType = media === "multipart/form-data" ? "multipart" : media === "application/x-www-form-urlencoded" ? "form" : "json";
        const body = resolveSchema(spec, content[media].schema ?? {});
        if (body.properties && Object.keys(body.properties).length) {
          for (const [k, v] of Object.entries(body.properties)) {
            if (k in properties) continue;
            properties[k] = v as JSONSchema7;
            params.push({ name: k, in: "body", pointer: `/${k}` });
          }
          for (const r of body.required ?? []) if (!required.includes(r)) required.push(r);
        } else {
          properties.body = { ...body, type: (body.type as any) ?? "object", description: [op.requestBody?.description, body.description].filter(Boolean).join(" — ") || "Request body" };
          params.push({ name: "body", in: "body", pointer: "" });
          if (op.requestBody?.required) required.push("body");
        }
      }

      const summary: string = op.summary ?? humanize(operationId);
      actions.push({
        id, name: summary,
        description: String(op.description ?? summary).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 600),
        resource, verb: verbFor(method, path, summary), tags: op.tags ?? [], visibility: "public",
        bindings: [{
          kind: "public", method: method.toUpperCase() as Binding["method"], baseUrl, pathTemplate: path,
          ...(contentType ? { contentType } : {}),
          auth: { type: "apiKey", header, ref: `${opts.product}:apiKey` },
          inputSchema: { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false },
          params,
          source: { type: "openapi", operationId, ...(op.externalDocs?.url ? { docsUrl: op.externalDocs.url } : {}) },
        }],
        replay: { status: "untested", runs: [] },
      });
    }
  }
  return actions;
}

function parseSpec(text: string): OpenAPIDoc | null {
  try {
    const v = text.trimStart().startsWith("{") ? JSON.parse(text) : YAML.parse(text);
    return v && typeof v === "object" && (v.openapi || v.swagger) && v.paths ? v : null;
  } catch { return null; }
}

/** Find OpenAPI specs for a product: llms.txt links and common paths on developer/docs/api hosts. Follows HTML indexes of several specs. */
export async function findOpenApiSpecs(productUrl: string, fetchFn: typeof fetch = fetch): Promise<{ urls: string[]; specs: OpenAPIDoc[] } | null> {
  const domain = registrableDomain(productUrl);
  const hosts = [`developers.${domain}`, `developer.${domain}`, `docs.${domain}`, `api.${domain}`, domain];
  const get = async (url: string) => {
    try {
      const r = await fetchFn(url, { signal: AbortSignal.timeout(20_000), headers: { accept: "application/json, application/yaml, text/plain, */*" } });
      return r.ok ? { text: await r.text(), type: r.headers.get("content-type") ?? "" } : null;
    } catch { return null; }
  };
  const tryUrl = async (url: string, depth = 0): Promise<{ urls: string[]; specs: OpenAPIDoc[] } | null> => {
    const r = await get(url);
    if (!r) return null;
    const spec = parseSpec(r.text);
    if (spec) return { urls: [url], specs: [spec] };
    if (depth === 0 && /html/.test(r.type)) {
      const links = [...r.text.matchAll(/href="([^"]+\.(?:json|ya?ml))"/g)].map((m) => new URL(m[1], url).toString());
      const out = { urls: [] as string[], specs: [] as OpenAPIDoc[] };
      for (const l of [...new Set(links)]) {
        const sub = await tryUrl(l, depth + 1);
        if (sub) { out.urls.push(...sub.urls); out.specs.push(...sub.specs); }
      }
      return out.specs.length ? out : null;
    }
    return null;
  };
  for (const host of hosts) {
    const llms = await get(`https://${host}/llms.txt`);
    if (llms) {
      const links = [...new Set([...llms.text.matchAll(/https?:\/\/[^\s)\]]+openapi[^\s)\]]*\.(?:json|ya?ml)/gi)].map((m) => m[0]))];
      const jsonFirst = [...links.filter((l) => l.endsWith(".json")), ...links.filter((l) => !l.endsWith(".json"))];
      for (const l of jsonFirst) { const r = await tryUrl(l); if (r) return r; }
    }
    for (const p of ["/openapi.json", "/openapi.yaml", "/swagger.json", "/v3/api-docs"]) {
      const r = await tryUrl(`https://${host}${p}`);
      if (r) return r;
    }
  }
  return null;
}
