import type { JSONSchema7 } from "json-schema";
import type { Action, Binding, ParamMapping } from "../catalog/schema";
import { inferSchema } from "./normalize";
import { verbFor } from "./openapi";

/** The parts of a Postman v2.1 collection this importer reads. */
type Desc = string | { content?: string } | undefined;
type PmUrl = string | { raw?: string; host?: string[] | string; path?: string[] | string; query?: { key: string; value?: string | null; description?: Desc; disabled?: boolean }[]; variable?: { key: string; value?: string; description?: Desc }[] };
type PmBody = { mode?: string; raw?: string; formdata?: { key: string; value?: string; type?: string; description?: Desc }[]; urlencoded?: { key: string; value?: string; description?: Desc }[] };
type PmItem = { name: string; item?: PmItem[]; request?: { method?: string; url?: PmUrl; body?: PmBody; description?: Desc } };
export type PostmanCollection = { info?: { name?: string; schema?: string }; auth?: { type?: string; apikey?: { key: string; value?: string }[] }; item: PmItem[] };

export type PostmanSkip = { key: string; name: string; folder: string; reason: string };

/** Method + path with every placeholder written `{}`: how an operation is compared across sources. */
export const opKey = (method: string, path: string) => `${method.toUpperCase()} ${path.replace(/\{[^}]+\}/g, "{}").replace(/\/$/, "") || "/"}`;

const text = (d: Desc) => (typeof d === "string" ? d : d?.content ?? "");
/** Postman descriptions are Markdown: keep the words. */
const plain = (d: Desc) => text(d).replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]+>/g, " ").replace(/[*`#>]|__/g, "").replace(/\s+/g, " ").trim();
const WRITE_NAME = /^(create|update|delete|send|add|remove)\b/i;

function camelId(name: string): string {
  const words = name.replace(/['’]/g, "").split(/[^A-Za-z0-9]+/).filter(Boolean).slice(0, 8);
  return words.map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join("") || "operation";
}

function typeFromExample(v: string | null | undefined): JSONSchema7 {
  if (v && /^-?\d+$/.test(v)) return { type: "integer" };
  if (v && /^(true|false)$/i.test(v)) return { type: "boolean" };
  return { type: "string" };
}

/** A null example says nothing about the type: drop "null"-only types so real values validate. */
function loosen(s: JSONSchema7): JSONSchema7 {
  const out: JSONSchema7 = { ...s };
  if (out.type === "null") delete out.type;
  delete out.required; // examples show what was sent once, not what is required
  if (out.properties) out.properties = Object.fromEntries(Object.entries(out.properties).map(([k, v]) => [k, typeof v === "object" ? loosen(v) : v]));
  if (out.items && typeof out.items === "object" && !Array.isArray(out.items)) out.items = loosen(out.items);
  return out;
}

/** Path segments of a Postman url, trimmed, with `:var` and `{{var}}` written `{var}`. */
function segmentsOf(u: PmUrl | undefined): string[] {
  const raw = typeof u === "string" ? u : u?.raw ?? "";
  const segs = typeof u === "object" && u.path ? (Array.isArray(u.path) ? u.path : u.path.split("/")) : raw.replace(/^[^/]*\/\/[^/]+|^\{\{[^}]+\}\}/, "").split("?")[0].split("/");
  return segs.map((s) => s.trim()).filter((s) => s !== "").map((s) => s.replace(/^:(.+)$/, "{$1}").replace(/^\{\{(.+)\}\}$/, "{$1}"));
}
const startsWith = (segs: string[], prefix: string[]) => prefix.length > 0 && prefix.every((b, i) => segs[i] === b);

/** The path relative to the base URL: a prefix that repeats the base URL's path (/v3) is dropped. */
function pathOf(segs: string[], basePath: string[]): string {
  return "/" + (startsWith(segs, basePath) ? segs.slice(basePath.length) : segs).join("/");
}

/** The request's own host, when it names one instead of a `{{baseUrl}}`-style variable. */
function hostOf(u: PmUrl | undefined): string | undefined {
  if (typeof u === "object" && u.host) {
    const h = (Array.isArray(u.host) ? u.host : [u.host]).join(".");
    return /\{\{/.test(h) ? undefined : h.toLowerCase();
  }
  const raw = typeof u === "string" ? u : u?.raw ?? "";
  return raw.match(/^https?:\/\/([^/?#]+)/i)?.[1].toLowerCase();
}

/**
 * Turn a Postman collection into public catalog actions. Operations the catalog already has (`existing.keys`, from
 * the OpenAPI specs) are skipped, so OpenAPI stays the source of truth; so are entries that contradict themselves.
 */
export function postmanToActions(
  c: PostmanCollection,
  opts: { product: string; baseUrl: string; auth?: { header: string; ref: string }; existing?: { keys: Set<string>; ids: Set<string> } },
): { actions: Action[]; skipped: PostmanSkip[] } {
  const baseUrl = opts.baseUrl.replace(/\/$/, "");
  const basePath = new URL(baseUrl).pathname.split("/").filter(Boolean);
  const baseHost = new URL(baseUrl).hostname.toLowerCase();
  const specIds = opts.existing?.ids ?? new Set<string>();
  const header = opts.auth?.header ?? c.auth?.apikey?.find((x) => x.key === "key")?.value ?? "api-key";
  const ref = opts.auth?.ref ?? `${opts.product}:apiKey`;
  const seenKeys = new Set(opts.existing?.keys ?? []);
  const usedIds = new Set(specIds);
  const actions: Action[] = [];
  const skipped: PostmanSkip[] = [];

  const visit = (items: PmItem[], folder: string[]) => {
    for (const it of items) {
      if (it.item) { visit(it.item, [...folder, it.name]); continue; }
      const r = it.request;
      if (!r) continue;
      const method = (r.method ?? "GET").toUpperCase() as Binding["method"];
      const segs = segmentsOf(r.url);
      const pathTemplate = pathOf(segs, basePath);
      const key = opKey(method, pathTemplate);
      const where = folder.join(" / ");
      const skip = (reason: string) => skipped.push({ key, name: it.name, folder: where, reason });
      if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) { skip(`method ${method} is not supported`); continue; }
      const host = hostOf(r.url);
      // Another host under the same versioned base path is the same API under an older name (api.sendinblue.com/v3).
      // Anything else is a different API, e.g. Brevo's tracker (in-automate.brevo.com) with its own "ma-key", not connected here.
      if (host && host !== baseHost && !startsWith(segs, basePath)) { skip(`on another API host (${host}) with its own credential, not connected by this app`); continue; }
      if (opts.existing?.keys.has(key)) { skip("already in the catalog (from the OpenAPI specs)"); continue; }
      if (seenKeys.has(key)) { skip("duplicate request in the collection"); continue; }
      if (method === "DELETE" && !pathTemplate.includes("{")) { skip("DELETE with no id in the path (inconsistent documentation entry)"); continue; }
      if (method === "GET" && WRITE_NAME.test(it.name)) { skip("named as a write but uses GET (inconsistent documentation entry)"); continue; }
      const properties: Record<string, JSONSchema7> = {};
      const required: string[] = [];
      const params: ParamMapping[] = [];
      const u = typeof r.url === "object" ? r.url : undefined;
      for (const name of [...pathTemplate.matchAll(/\{([^}]+)\}/g)].map((m) => m[1])) {
        const v = u?.variable?.find((x) => x.key === name);
        properties[name] = { type: "string", ...(plain(v?.description) ? { description: plain(v?.description) } : {}) };
        required.push(name);
        params.push({ name, in: "path", pointer: name });
      }
      for (const q of u?.query ?? []) {
        if (!q.key || properties[q.key]) continue;
        properties[q.key] = { ...typeFromExample(q.value), ...(plain(q.description) ? { description: plain(q.description) } : {}) };
        params.push({ name: q.key, in: "query", pointer: q.key });
      }

      let contentType: Binding["contentType"];
      const body = r.body;
      if (body?.mode === "raw" && body.raw?.trim()) {
        contentType = "json";
        let example: unknown;
        try { example = JSON.parse(body.raw); } catch { example = undefined; }
        if (example && typeof example === "object" && !Array.isArray(example)) {
          for (const [k, v] of Object.entries(example)) {
            if (properties[k]) continue;
            const s = loosen(inferSchema([v]));
            const ex = v !== null && typeof v !== "object" ? { examples: [v] } : {};
            properties[k] = { ...s, ...ex } as JSONSchema7;
            params.push({ name: k, in: "body", pointer: `/${k.replace(/~/g, "~0").replace(/\//g, "~1")}` });
          }
        } else {
          properties.body = { ...(Array.isArray(example) ? loosen(inferSchema([example])) : { type: "object" }), description: "Request body (see the Postman example for its shape)" };
          params.push({ name: "body", in: "body", pointer: "" });
        }
      } else if (body?.mode === "formdata" || body?.mode === "urlencoded") {
        contentType = body.mode === "formdata" ? "multipart" : "form";
        for (const f of (body.mode === "formdata" ? body.formdata : body.urlencoded) ?? []) {
          if (!f.key || properties[f.key]) continue;
          const file = (f as { type?: string }).type === "file";
          properties[f.key] = { type: "string", ...(file ? { description: "file upload" } : plain(f.description) ? { description: plain(f.description) } : {}) };
          params.push({ name: f.key, in: "body", pointer: `/${f.key}` });
        }
      }

      const resource = pathTemplate.split("/").filter(Boolean)[0]?.replace(/[{}]/g, "") || "root";
      let id = `${resource}.${camelId(it.name)}`;
      // Same name as an operation from the specs, at another path: the collection documents an older path of it.
      if (specIds.has(id)) { skip(`same operation as ${id} from the OpenAPI specs, documented at another path`); continue; }
      seenKeys.add(key);
      if (usedIds.has(id)) id = `${id}.${method.toLowerCase()}`;
      for (let n = 2; usedIds.has(id); n++) id = `${resource}.${camelId(it.name)}${n}`;
      usedIds.add(id);

      const description = (plain(r.description) || it.name).slice(0, 600);
      actions.push({
        id, name: it.name, description, resource, verb: verbFor(method, pathTemplate, it.name),
        tags: ["postman", ...(where ? [where] : [])], visibility: "public",
        bindings: [{
          kind: "public", method, baseUrl, pathTemplate, ...(contentType ? { contentType } : {}),
          auth: { type: "apiKey", header, ref },
          inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) },
          params,
          source: { type: "postman", operationId: camelId(it.name), collection: c.info?.name ?? "Postman collection", folder: where },
        }],
        replay: { status: "untested", runs: [] },
      });
    }
  };
  visit(c.item ?? [], []);
  return { actions, skipped };
}

/**
 * What an import does to a catalog: the actions to add or replace, earlier Postman actions to remove (no longer
 * produced), and what was skipped. The API base URL and key header come from the OpenAPI actions unless `base` is given
 * (a collection's own base URL is often a Postman mock server).
 */
export function importPlan(catalog: Action[], c: PostmanCollection, opts: { product: string; base?: string }) {
  const specBindings = catalog.flatMap((a) => a.bindings.filter((b) => b.kind === "public" && b.source.type === "openapi"));
  if (!specBindings.length && !opts.base) throw new Error("No public API in the catalog yet: run public discovery first, or pass --base.");
  const count = new Map<string, number>();
  for (const b of specBindings) count.set(b.baseUrl, (count.get(b.baseUrl) ?? 0) + 1);
  const baseUrl = opts.base ?? [...count].sort((x, y) => y[1] - x[1])[0][0];
  const keyBinding = specBindings.find((b) => b.auth.type === "apiKey");
  const auth = keyBinding?.auth.type === "apiKey" ? { header: keyBinding.auth.header, ref: keyBinding.auth.ref } : undefined;
  const isPostman = (a: Action) => a.bindings.some((b) => b.source.type === "postman");
  const others = catalog.filter((a) => !isPostman(a));
  const existing = {
    keys: new Set(others.flatMap((a) => a.bindings.filter((b) => b.kind === "public").map((b) => opKey(b.method, b.pathTemplate)))),
    ids: new Set(others.map((a) => a.id)),
  };
  const { actions, skipped } = postmanToActions(c, { product: opts.product, baseUrl, auth, existing });
  const produced = new Set(actions.map((a) => a.id));
  const remove = catalog.filter((a) => isPostman(a) && !produced.has(a.id)).map((a) => a.id);
  return { actions, skipped, remove, baseUrl };
}
