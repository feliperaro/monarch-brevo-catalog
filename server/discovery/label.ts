import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { JSONSchema7 } from "json-schema";
import type { Action, Binding, HeaderRecipe, ParamMapping } from "../catalog/schema";
import { refs } from "../connect/session";
import { isSensitiveKey, redactUrl, redactValue, scrubStrings } from "../catalog/redact";
import { model, type LlmClient } from "../llm";
import { parsedRequestBody, parsedResponseBody, type Cluster } from "./normalize";

export const LabelSchema = z.object({
  isBusinessAction: z.boolean(),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  resource: z.string(),
  verb: z.enum(["read", "create", "update", "delete", "send", "other"]),
  sameAsOperationId: z.string().nullable(),
  params: z.array(z.object({
    name: z.string(), in: z.enum(["path", "query", "body"]), pointer: z.string(), description: z.string(), required: z.boolean(),
  })),
});
export type Label = z.infer<typeof LabelSchema>;

const SYSTEM = `You map a web application's internal HTTP endpoints to business actions for an AI agent catalog.
You get one endpoint (method, URL template, redacted request/response samples, the app pages that triggered it) and candidate operations from the product's public API.
Decide:
- isBusinessAction: false for telemetry, feature flags, polling, UI preferences, translations, health checks, or session plumbing. true when a user would recognise it as something they do or look up (create a segment, list campaigns, rename a template, get account usage).
- id: "<resource>.<verbNoun>" in camelCase, e.g. "segments.create", "emailCampaigns.duplicate".
- name: "Verb a noun" business wording, e.g. "Duplicate an email campaign". description: one or two sentences on what it does and what it returns.
- resource: when a public candidate is about the same kind of object, use its resource exactly (contact lists are "contacts" in the public API); otherwise a short camelCase plural noun.
- sameAsOperationId: the candidate's operationId ONLY if this endpoint has the same business effect on the same resource (same result for the user). A merely related or similar operation is null.
- params: the inputs a user would choose. Path placeholders appear as {id} in the template, in order: give each a meaningful name with in "path" and pointer = that name. Body inputs use in "body" and a JSON pointer like "/name" or "/settings/subject". Query inputs use in "query" and pointer = the query key. Leave out constants the app always sends the same way.`;

const trunc = (v: unknown, n = 2000) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s && s.length > n ? s.slice(0, n) + "…" : s;
};

/** Label one endpoint. Null means "not a business action" (or a refusal); API and parse errors throw, so the caller can tell them apart. */
/** `known` = the session's values (cookies, localStorage, keys): redacted from everything sent to the model. */
export async function labelCluster(c: Cluster, candidates: Action[], client: LlmClient, known: string[] = []): Promise<Label | null> {
  const samples = c.samples.slice(-2).map((s) => ({
    url: redactUrl(s.url, known),
    status: s.status,
    requestBody: trunc(redactValue(parsedRequestBody(s), known)),
    responseBody: trunc(redactValue(parsedResponseBody(s), known)),
  }));
  const pages = [...new Set(c.samples.map((s) => redactUrl(s.pageUrl, known)))].slice(0, 3);
  const cands = candidates.slice(0, 5).map((a) => {
    const b = a.bindings.find((x) => x.kind === "public");
    return { id: a.id, resource: a.resource, operationId: b && b.source.type !== "capture" ? b.source.operationId : undefined, method: b?.method, path: b?.pathTemplate, summary: a.name };
  });
  const user = JSON.stringify({ endpoint: scrubStrings(`${c.method} ${c.origin}${c.pathTemplate}`, known), queryKeys: c.queryKeys, pages, samples, publicCandidates: cands }, null, 1);
  const res = await client.messages.parse({
    model: model(),
    max_tokens: 4000,
    system: SYSTEM,
    output_config: { effort: "low", format: zodOutputFormat(LabelSchema) },
    messages: [{ role: "user", content: user }],
  });
  if (res.stop_reason === "refusal") return null;
  if (!res.parsed_output) throw new Error(`no structured label (stop_reason ${res.stop_reason})`);
  const label = LabelSchema.parse(res.parsed_output);
  return label.isBusinessAction ? label : null;
}

/** A sample that was null says nothing about the field's type: drop "null"-only types (recursively) so real values validate. */
function loosenNulls(s: JSONSchema7): JSONSchema7 {
  const out: JSONSchema7 = { ...s };
  if (out.type === "null") delete out.type;
  if (out.properties) out.properties = Object.fromEntries(Object.entries(out.properties).map(([k, v]) => [k, typeof v === "object" ? loosenNulls(v) : v]));
  if (out.items && typeof out.items === "object" && !Array.isArray(out.items)) out.items = loosenNulls(out.items);
  return out;
}

function schemaAt(root: JSONSchema7 | undefined, pointer: string): JSONSchema7 | undefined {
  let cur: any = root;
  for (const part of pointer.split("/").filter(Boolean)) {
    if (!cur) return undefined;
    cur = /^\d+$/.test(part) ? cur.items : cur.properties?.[part];
  }
  return cur;
}

function setAt(obj: any, pointer: string, value: unknown): any {
  const parts = pointer.split("/").filter(Boolean);
  if (!parts.length) return value;
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (cur[k] === undefined || typeof cur[k] !== "object") cur[k] = /^\d+$/.test(parts[i + 1]) ? [] : {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
}

/** Build the catalog action for a labelled cluster. With publicMatch, returns the public action plus this private binding ("both"). */
export function clusterToAction(c: Cluster, label: Label, ctx: { product: string; captureIds: string[]; recipes: HeaderRecipe[]; publicMatch?: Action }): Action {
  // Rename {id} placeholders, in order, to the labelled path params; unlabelled ones stay id, id2, ...
  const pathParams = label.params.filter((p) => p.in === "path");
  let i = 0;
  const extraPath: string[] = [];
  const pathTemplate = c.pathTemplate.replace(/\{id\}/g, () => {
    const p = pathParams[i];
    const name = p?.pointer || p?.name || (i === 0 ? "id" : `id${i + 1}`);
    if (!p) extraPath.push(name);
    i++;
    return `{${name}}`;
  });

  const properties: Record<string, JSONSchema7> = {};
  const required: string[] = [];
  const params: ParamMapping[] = [];
  const withBody = c.samples.filter((s) => parsedRequestBody(s) !== undefined).at(-1);
  const latestBody = withBody ? parsedRequestBody(withBody) : undefined;
  const reqType = withBody ? Object.entries(withBody.requestHeaders).find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "" : "";
  // The captured content-type decides how to replay; a body we can't template (text, binary) is left out.
  const contentType: Binding["contentType"] = /x-www-form-urlencoded/i.test(reqType) ? "form" : latestBody && typeof latestBody === "object" ? "json" : undefined;
  let bodyTemplate: unknown = contentType && latestBody && typeof latestBody === "object" ? structuredClone(latestBody) : undefined;

  for (const p of label.params) {
    if (p.in === "path" && !c.pathTemplate.includes("{id}")) continue;
    const inferred = p.in === "body" ? schemaAt(c.bodySchema, p.pointer) : undefined;
    const base: JSONSchema7 = inferred ? loosenNulls(inferred) : { type: p.in === "path" ? ["string", "integer"] as any : "string" };
    delete (base as any).required;
    properties[p.name] = { ...base, ...(p.description ? { description: p.description } : {}) };
    if (p.required) required.push(p.name);
    params.push({ name: p.name, in: p.in, pointer: p.in === "path" ? p.pointer || p.name : p.pointer });
    if (p.in === "body" && bodyTemplate !== undefined && p.pointer) bodyTemplate = setAt(bodyTemplate, p.pointer, `<${p.name}>`);
  }
  for (const name of extraPath) {
    properties[name] = { type: ["string", "integer"] as any, description: "Identifier taken from the URL" };
    required.push(name);
    params.push({ name, in: "path", pointer: name });
  }

  // Query constants from the latest sample; mapped params override them and secret-looking keys are never stored.
  const mappedQuery = new Set(params.filter((p) => p.in === "query").map((p) => p.pointer));
  const queryTemplate: Record<string, string> = {};
  const latestUrl = c.samples.at(-1)?.url;
  if (latestUrl) for (const [k, v] of new URL(latestUrl).searchParams) if (!mappedQuery.has(k) && !isSensitiveKey(k)) queryTemplate[k] = v;

  const binding: Binding = {
    kind: "private",
    method: c.method as Binding["method"],
    baseUrl: c.origin,
    pathTemplate,
    ...(contentType ? { contentType } : {}),
    auth: { type: "session", ref: refs.storageState(ctx.product), headers: ctx.recipes },
    inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) },
    params,
    ...(bodyTemplate !== undefined ? { bodyTemplate } : {}),
    ...(Object.keys(queryTemplate).length ? { queryTemplate } : {}),
    captureKey: c.key,
    source: { type: "capture", captureIds: ctx.captureIds },
  };

  if (ctx.publicMatch) {
    const pub = ctx.publicMatch.bindings.filter((b) => b.kind === "public");
    return { ...ctx.publicMatch, bindings: [...pub, binding], visibility: "both" };
  }
  return {
    id: label.id, name: label.name, description: label.description, resource: label.resource, verb: label.verb,
    tags: ["captured"], visibility: "private", bindings: [binding], replay: { status: "untested", runs: [] },
  };
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}
