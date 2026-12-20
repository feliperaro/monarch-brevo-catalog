import { z } from "zod";
import type { JSONSchema7 } from "json-schema";

export const VisibilitySchema = z.enum(["public", "private", "both"]);
export const VerbSchema = z.enum(["read", "create", "update", "delete", "send", "other"]);

export const ParamMappingSchema = z.object({
  name: z.string(),
  in: z.enum(["path", "query", "body"]),
  /** path variable name | query key | JSON pointer into the body ("" = whole body) */
  pointer: z.string(),
});

export const ValueSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("static"), value: z.string() }),
  z.object({ kind: z.literal("cookie"), cookie: z.string() }),
  z.object({ kind: z.literal("vault"), ref: z.string() }),
  /** A value the app keeps in localStorage (often a bearer token), read from the stored session at replay; `prefix` e.g. "Bearer ". */
  z.object({ kind: z.literal("localStorage"), origin: z.string(), key: z.string(), prefix: z.string().optional() }),
]);

export const HeaderRecipeSchema = z.object({ name: z.string(), source: ValueSourceSchema });
/** A secret body field (CSRF token, nonce…) rebuilt at replay time instead of being stored in the catalog. */
export const BodySecretSchema = z.object({ pointer: z.string(), source: ValueSourceSchema });
/** A session value in the URL: a path placeholder `{key}` or a query key, rebuilt at replay time. */
export const UrlSecretSchema = z.object({ in: z.enum(["path", "query"]), key: z.string(), source: ValueSourceSchema });

const JsonSchemaZ = z.custom<JSONSchema7>((v) => typeof v === "object" && v !== null);

export const BindingSchema = z.object({
  kind: z.enum(["public", "private"]),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  baseUrl: z.string(),
  pathTemplate: z.string(),
  /** form = application/x-www-form-urlencoded, multipart = multipart/form-data */
  contentType: z.enum(["json", "form", "multipart"]).optional(),
  auth: z.discriminatedUnion("type", [
    z.object({ type: z.literal("apiKey"), header: z.string(), ref: z.string() }),
    z.object({ type: z.literal("session"), ref: z.string(), headers: z.array(HeaderRecipeSchema) }),
  ]),
  inputSchema: JsonSchemaZ,
  params: z.array(ParamMappingSchema),
  bodyTemplate: z.unknown().optional(),
  bodySecrets: z.array(BodySecretSchema).optional(),
  urlSecrets: z.array(UrlSecretSchema).optional(),
  /** Query constants the app always sends (mapped params override them). */
  queryTemplate: z.record(z.string(), z.string()).optional(),
  /** Stable id of the captured endpoint (method + origin + path template), so re-discovery reuses the action. */
  captureKey: z.string().optional(),
  source: z.discriminatedUnion("type", [
    z.object({ type: z.literal("openapi"), operationId: z.string(), docsUrl: z.string().optional() }),
    /** From a Postman collection the product publishes: operations its OpenAPI specs leave out. */
    z.object({ type: z.literal("postman"), operationId: z.string(), collection: z.string(), folder: z.string() }),
    z.object({ type: z.literal("capture"), captureIds: z.array(z.string()) }),
  ]),
});

export const ReplayRefSchema = z.object({
  runId: z.string(), at: z.string(), ok: z.boolean(), freshAgent: z.boolean(), verified: z.boolean(),
  binding: z.enum(["public", "private"]).optional(),
});
const ReplayStatusSchema = z.enum(["verified", "failed", "untested"]);

export const ActionSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  resource: z.string(),
  verb: VerbSchema,
  tags: z.array(z.string()),
  visibility: VisibilitySchema,
  bindings: z.array(BindingSchema).min(1),
  /** Who found the private binding: the read-only crawl, the model exploring, or a person recording a flow. */
  discoveredBy: z.enum(["crawl", "explorer", "recording"]).optional(),
  replay: z.object({
    status: ReplayStatusSchema,
    /** Status per binding kind, so a "both" action shows whether its private binding was replayed. */
    byBinding: z.object({ public: ReplayStatusSchema.optional(), private: ReplayStatusSchema.optional() }).optional(),
    runs: z.array(ReplayRefSchema),
  }),
});

export const CatalogSchema = z.object({ product: z.string(), generatedAt: z.string(), actions: z.array(ActionSchema) });

export const CaptureSchema = z.object({
  id: z.string(),
  at: z.string(),
  pageUrl: z.string(),
  request: z.object({ method: z.string(), url: z.string(), headers: z.record(z.string(), z.string()), body: z.unknown().optional() }),
  response: z.object({ status: z.number(), contentType: z.string(), bodySample: z.unknown().optional() }),
});

export const ReplayRunSchema = z.object({
  runId: z.string(),
  chatId: z.string(),
  at: z.string(),
  actionId: z.string(),
  binding: z.enum(["public", "private"]),
  freshAgent: z.boolean(),
  params: z.unknown(),
  request: z.object({ method: z.string(), url: z.string(), headers: z.record(z.string(), z.string()), body: z.unknown().optional() }),
  response: z.object({ status: z.number(), body: z.unknown() }),
  ok: z.boolean(),
  verifiedBy: z.object({ runId: z.string(), actionId: z.string() }).optional(),
  /** The distinctive test value (or id) in the verifying read that proved the write. */
  evidence: z.string().optional(),
});

export type Visibility = z.infer<typeof VisibilitySchema>;
export type Verb = z.infer<typeof VerbSchema>;
export type ParamMapping = z.infer<typeof ParamMappingSchema>;
export type HeaderRecipe = z.infer<typeof HeaderRecipeSchema>;
export type BodySecret = z.infer<typeof BodySecretSchema>;
export type UrlSecret = z.infer<typeof UrlSecretSchema>;
export type ValueSource = z.infer<typeof ValueSourceSchema>;
export type Binding = z.infer<typeof BindingSchema>;
export type ReplayRef = z.infer<typeof ReplayRefSchema>;
export type Action = z.infer<typeof ActionSchema>;
export type Catalog = z.infer<typeof CatalogSchema>;
export type Capture = z.infer<typeof CaptureSchema>;
export type ReplayRun = z.infer<typeof ReplayRunSchema>;

export function computeVisibility(bindings: Pick<Binding, "kind">[]): Visibility {
  const pub = bindings.some((b) => b.kind === "public");
  const priv = bindings.some((b) => b.kind === "private");
  return pub && priv ? "both" : priv ? "private" : "public";
}

export function replayStatus(runs: ReplayRef[]): Action["replay"]["status"] {
  if (runs.some((r) => r.verified)) return "verified";
  if (runs.length > 0 && !runs.some((r) => r.ok)) return "failed";
  return "untested";
}

/** Overall status plus one status per binding the action has (runs without a binding count as public, the default). */
export function replaySummary(bindings: Pick<Binding, "kind">[], runs: ReplayRef[]): Action["replay"] {
  const byBinding: NonNullable<Action["replay"]["byBinding"]> = {};
  for (const k of new Set(bindings.map((b) => b.kind))) byBinding[k] = replayStatus(runs.filter((r) => (r.binding ?? "public") === k));
  return { status: replayStatus(runs), byBinding, runs };
}
