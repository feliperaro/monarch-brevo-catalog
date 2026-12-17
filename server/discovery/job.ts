import { randomUUID, createHash } from "node:crypto";
import type { Action, Binding, Capture, Visibility } from "../catalog/schema";
import type { CatalogStore } from "../catalog/store";
import { CatalogIndex } from "../catalog/search";
import { expandSecrets, redactExchange, scrubStrings } from "../catalog/redact";
import type { Vault } from "../vault";
import type { LlmClient } from "../llm";
import { loadStorageState, refs, type StorageState } from "../connect/session";
import { findOpenApiSpecs, openApiToActions, type OpenAPIDoc } from "./openapi";
import { crawl, startGuidedRecording } from "./crawler";
import { clusterExchanges, parsedRequestBody, parsedResponseBody, type Cluster, type RawExchange } from "./normalize";
import { bodySecretRecipes, headerRecipes } from "./authRecipe";
import { clusterToAction, labelCluster, mapLimit } from "./label";

export type DiscoveryEvent =
  | { type: "phase"; phase: "public" | "crawl" | "record" | "normalize" | "label" | "save" }
  | { type: "progress"; phase: string; done: number; total?: number; message: string }
  | { type: "action"; id: string; name: string; visibility: Visibility }
  | { type: "log"; level: "info" | "warn"; message: string }
  | { type: "done"; counts: { public: number; private: number; both: number; captures: number } }
  | { type: "error"; message: string };

export class DiscoveryJob {
  readonly id = randomUUID();
  readonly events: DiscoveryEvent[] = [];
  readonly controller = new AbortController();
  finished = false;
  private subs = new Set<(e: DiscoveryEvent) => void>();
  constructor(readonly product: string, readonly kind: "discovery" | "recording") {}
  emit(e: DiscoveryEvent) {
    this.events.push(e);
    if (e.type === "done" || e.type === "error") this.finished = true;
    for (const s of this.subs) s(e);
  }
  subscribe(fn: (e: DiscoveryEvent) => void): () => void { this.subs.add(fn); return () => this.subs.delete(fn); }
  cancel() { this.controller.abort(); }
  get signal() { return this.controller.signal; }
}

const jobs = new Map<string, DiscoveryJob>();
export const getJob = (id: string) => jobs.get(id);

type Deps = {
  vault: Vault; store: CatalogStore; client: LlmClient;
  crawlFn?: typeof crawl;
  recordFn?: typeof startGuidedRecording;
  findSpecs?: (url: string) => Promise<{ urls: string[]; specs: OpenAPIDoc[] } | null>;
  maxPages?: number;
};

class Cancelled extends Error { constructor() { super("cancelled"); } }
const check = (job: DiscoveryJob) => { if (job.signal.aborted) throw new Cancelled(); };

/** Keep response samples small: first 3 array items, strings ≤ 500 chars. */
function sample(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return v.length > 500 ? v.slice(0, 500) + "…" : v;
  if (Array.isArray(v)) return v.slice(0, 3).map((x) => sample(x, depth + 1));
  if (v && typeof v === "object") return depth > 6 ? "…" : Object.fromEntries(Object.entries(v).slice(0, 60).map(([k, x]) => [k, sample(x, depth + 1)]));
  return v;
}

function captureFrom(e: RawExchange, clusterKey: string, i: number): Capture {
  const id = `${createHash("sha1").update(clusterKey).digest("hex").slice(0, 10)}-${Date.parse(e.at) || Date.now()}-${i}`;
  const ct = Object.entries(e.responseHeaders).find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";
  const reqBody = parsedRequestBody(e);
  const resBody = parsedResponseBody(e);
  return {
    id, at: e.at, pageUrl: e.pageUrl,
    request: { method: e.method, url: e.url, headers: e.requestHeaders, ...(reqBody !== undefined ? { body: reqBody } : {}) },
    response: { status: e.status, contentType: ct, ...(resBody !== undefined ? { bodySample: sample(resBody) } : {}) },
  };
}

function words(c: Cluster): string {
  const fromPath = c.pathTemplate.replace(/\{[^}]+\}/g, " ").replace(/\b(api|v\d+|ajax|internal)\b/gi, " ");
  const fromPages = c.samples.map((s) => { try { return new URL(s.pageUrl).pathname; } catch { return ""; } }).join(" ");
  return `${fromPath} ${fromPages}`.replace(/[^a-zA-Z]+/g, " ").trim();
}

/** Everything of a private binding that came from a capture and lands in catalog.json goes through the same scrub as captures. */
function scrubBinding(b: Binding, known: string[]): Binding {
  if (b.kind !== "private") return b;
  return {
    ...b,
    pathTemplate: scrubStrings(b.pathTemplate, known),
    ...(b.bodyTemplate !== undefined ? { bodyTemplate: scrubStrings(b.bodyTemplate, known) } : {}),
    ...(b.queryTemplate ? { queryTemplate: scrubStrings(b.queryTemplate, known) } : {}),
    ...(b.auth.type === "session" ? { auth: { ...b.auth, headers: b.auth.headers.map((h) => (h.source.kind === "static" ? { ...h, source: { ...h.source, value: scrubStrings(h.source.value, known) } } : h)) } } : {}),
  };
}

/** normalize → label → save for a batch of recorded exchanges. */
async function processExchanges(job: DiscoveryJob, exchanges: RawExchange[], ss: StorageState, appOrigin: string, deps: Deps): Promise<void> {
  job.emit({ type: "phase", phase: "normalize" });
  const clusters = clusterExchanges(exchanges, appOrigin);
  job.emit({ type: "progress", phase: "normalize", done: clusters.length, message: `${exchanges.length} requests → ${clusters.length} distinct endpoints` });
  check(job);

  job.emit({ type: "phase", phase: "label" });
  const catalog = await deps.store.load();
  const index = new CatalogIndex(catalog.actions);
  const byOperationId = new Map<string, Action>();
  const byCaptureKey = new Map<string, Action>();
  for (const a of catalog.actions) for (const b of a.bindings) {
    if (b.source.type === "openapi") byOperationId.set(b.source.operationId, a);
    if (b.captureKey) byCaptureKey.set(b.captureKey, a);
  }

  const results: { action: Action; captures: Capture[] }[] = [];
  let done = 0;
  await mapLimit(clusters, 4, async (c) => {
    check(job);
    const candidates = index.search(words(c), { visibility: "public", limit: 5 });
    const label = await labelCluster(c, candidates, deps.client);
    done++;
    job.emit({ type: "progress", phase: "label", done, total: clusters.length, message: label ? `${c.method} ${c.pathTemplate} → ${label.name}` : `${c.method} ${c.pathTemplate} → skipped (not a business action)` });
    if (!label) return;
    const { recipes, vaultValues } = headerRecipes(c.samples, ss, job.product);
    for (const [ref, v] of Object.entries(vaultValues)) await deps.vault.set(ref, v);
    const captures = c.samples.slice(-3).map((s, i) => captureFrom(s, c.key, i));
    let publicMatch = label.sameAsOperationId ? byOperationId.get(label.sameAsOperationId) : undefined;
    const existing = byCaptureKey.get(c.key);
    if (existing) {
      // Same endpoint seen before: keep its action id (and its replay history) whatever the new label says.
      label.id = existing.id;
      publicMatch = existing.bindings.some((b) => b.kind === "public") ? existing : undefined;
    } else if (!publicMatch && index.get(label.id)?.bindings.some((b) => b.kind === "public")) label.id = `${label.id}App`;
    const action = clusterToAction(c, label, { product: job.product, captureIds: captures.map((x) => x.id), recipes, publicMatch });
    const priv = action.bindings.find((b) => b.kind === "private")!;
    if (priv.bodyTemplate !== undefined) {
      const sec = bodySecretRecipes(priv.bodyTemplate, ss, job.product, c.key);
      for (const [ref, v] of Object.entries(sec.vaultValues)) await deps.vault.set(ref, v);
      priv.bodyTemplate = sec.template;
      if (sec.bodySecrets.length) priv.bodySecrets = sec.bodySecrets;
    }
    results.push({ action, captures });
    job.emit({ type: "action", id: action.id, name: action.name, visibility: action.visibility });
  });
  check(job);

  job.emit({ type: "phase", phase: "save" });
  const known = expandSecrets(deps.vault.values());
  for (const r of results) for (const cap of r.captures) await deps.store.saveCapture(redactExchange(cap, known));
  await deps.store.upsertActions(results.map((r) => ({ ...r.action, bindings: r.action.bindings.map((b) => scrubBinding(b, known)) })));
}

async function finish(job: DiscoveryJob, store: CatalogStore, captures: number) {
  const c = await store.load();
  const n = (v: Visibility) => c.actions.filter((a) => a.visibility === v).length;
  job.emit({ type: "done", counts: { public: n("public"), private: n("private"), both: n("both"), captures } });
}

function fail(job: DiscoveryJob, e: unknown) {
  job.emit({ type: "error", message: e instanceof Cancelled || job.signal.aborted ? "cancelled" : (e as Error).message });
}

export function startDiscovery(opts: { product: string; productUrl: string; mode: "full" | "publicOnly"; maxPages?: number }, deps: Deps): DiscoveryJob {
  const job = new DiscoveryJob(opts.product, "discovery");
  jobs.set(job.id, job);
  (async () => {
    job.emit({ type: "phase", phase: "public" });
    const found = await (deps.findSpecs ?? ((u) => findOpenApiSpecs(u)))(opts.productUrl);
    if (found) {
      const actions = found.specs.flatMap((s) => openApiToActions(s, { product: opts.product }));
      job.emit({ type: "progress", phase: "public", done: actions.length, message: `${found.urls.length} OpenAPI spec(s) → ${actions.length} documented operations` });
      await deps.store.upsertActions(actions);
    } else job.emit({ type: "log", level: "warn", message: "No public OpenAPI spec found; continuing with private discovery only." });
    check(job);

    let exchanges: RawExchange[] = [];
    const ss = loadStorageState(opts.product, deps.vault);
    const appOrigin = deps.vault.get(refs.appOrigin(opts.product));
    if (opts.mode === "full") {
      if (!ss || !appOrigin) job.emit({ type: "log", level: "warn", message: "Web session not connected: skipping private discovery. Connect it on the Connect page." });
      else {
        job.emit({ type: "phase", phase: "crawl" });
        await (deps.crawlFn ?? crawl)({
          startUrl: appOrigin + "/", storageState: ss, maxPages: opts.maxPages ?? deps.maxPages ?? 60, headless: true, signal: job.signal,
          onPage: (url, n) => job.emit({ type: "progress", phase: "crawl", done: n, total: opts.maxPages ?? deps.maxPages ?? 60, message: url.split("?")[0] }),
          onExchange: (e) => exchanges.push(e),
        });
        check(job);
        await processExchanges(job, exchanges, ss, appOrigin, deps);
        await finish(job, deps.store, exchanges.length);
        return;
      }
    }
    job.emit({ type: "phase", phase: "save" });
    await finish(job, deps.store, 0);
  })().catch((e) => fail(job, e));
  return job;
}

/** Guided mode: a visible signed-in browser records what the user does; stop() turns it into catalog actions. */
export async function startRecording(product: string, deps: Deps): Promise<{ job: DiscoveryJob; stop: () => Promise<void> }> {
  const ss = loadStorageState(product, deps.vault);
  const appOrigin = deps.vault.get(refs.appOrigin(product));
  if (!ss || !appOrigin) throw new Error("Web session not connected. Connect it on the Connect page first.");
  const job = new DiscoveryJob(product, "recording");
  jobs.set(job.id, job);
  const exchanges: RawExchange[] = [];
  job.emit({ type: "phase", phase: "record" });
  const rec = await (deps.recordFn ?? startGuidedRecording)({
    startUrl: appOrigin + "/", storageState: ss,
    onExchange: (e) => { exchanges.push(e); if (["xhr", "fetch"].includes(e.resourceType)) job.emit({ type: "progress", phase: "record", done: exchanges.length, message: `${e.method} ${e.url.split("?")[0]}` }); },
  });
  return {
    job,
    stop: async () => {
      try {
        const fresh = await rec.stop();
        await deps.vault.set(refs.storageState(product), JSON.stringify(fresh));
        await processExchanges(job, exchanges, fresh, appOrigin, deps);
        await finish(job, deps.store, exchanges.length);
      } catch (e) { fail(job, e); }
    },
  };
}
