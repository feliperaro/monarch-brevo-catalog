import { randomUUID, createHash } from "node:crypto";
import { join } from "node:path";
import type { Action, Binding, Capture, Visibility } from "../catalog/schema";
import type { CatalogStore } from "../catalog/store";
import { CatalogIndex } from "../catalog/search";
import { containsSecret, expandSecrets, redactExchange, scrubStrings } from "../catalog/redact";
import type { Vault } from "../vault";
import type { LlmClient } from "../llm";
import { loadStorageState, refs, saveStorageState, type StorageState } from "../connect/session";
import { findOpenApiSpecs, openApiToActions, type OpenAPIDoc } from "./openapi";
import { crawl, startGuidedRecording } from "./crawler";
import { committedUrl, keepTestValues, shapeOf } from "../catalog/shape";
import { clusterExchanges, parsedRequestBody, parsedResponseBody, type Cluster, type RawExchange } from "./normalize";
import { bodySecretRecipes, headerRecipes, urlSecretRecipes } from "./authRecipe";
import { clusterToAction, labelCluster, mapLimit, type Label } from "./label";
import { DEFAULT_BUDGET, runExplorer, type ExploreBudget } from "../explore/agent";
import { registrableDomain } from "../config";
import { appShellUrl, crosscheck, readPublicJs } from "./jsRead";
import { writeAtomic } from "../fsutil";
import { modelErrorText } from "../agent/modelError";

export type DiscoveryEvent =
  | { type: "phase"; phase: "public" | "javascript" | "crawl" | "record" | "explore" | "normalize" | "label" | "save" }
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
  constructor(readonly product: string, readonly kind: "discovery" | "recording" | "exploration") {}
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
  crawlFn?: (opts: Parameters<typeof crawl>[0]) => Promise<StorageState | undefined | void>;
  recordFn?: typeof startGuidedRecording;
  findSpecs?: (url: string) => Promise<{ urls: string[]; specs: OpenAPIDoc[] } | null>;
  maxPages?: number;
  /** Public files only (the JavaScript read): no cookie, no key. Default: fetch with a 20 s timeout; throws when not 200. */
  fetchText?: (url: string) => Promise<string>;
};

const JS_MAX_FILES = 300;
const defaultFetchText = async (u: string) => {
  const r = await fetch(u, { headers: { "user-agent": "Mozilla/5.0 (catalog discovery)" }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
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
    id, at: e.at, pageUrl: committedUrl(e.pageUrl),
    // Committed evidence: what was sent (test values only) and the shape of the answer, never the user's data.
    request: { method: e.method, url: committedUrl(e.url), headers: e.requestHeaders, ...(reqBody !== undefined ? { body: keepTestValues(reqBody) } : {}) },
    response: { status: e.status, contentType: ct, ...(resBody !== undefined ? { bodySample: shapeOf(sample(resBody)) } : {}) },
  };
}

function words(c: Cluster): string {
  const fromPath = c.pathTemplate.replace(/\{[^}]+\}/g, " ").replace(/\b(api|v\d+|ajax|internal)\b/gi, " ");
  const fromPages = c.samples.map((s) => { try { return new URL(s.pageUrl).pathname; } catch { return ""; } }).join(" ");
  return `${fromPath} ${fromPages}`.replace(/[^a-zA-Z]+/g, " ").trim();
}

/** Safety net: everything of a private binding that lands in catalog.json goes through the same scrub as captures. Recipes have already moved the session values out, so this should change nothing. */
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

/** The endpoint key stored in the catalog: as captured, or a hash when the URL itself holds a session value or a real email. */
const storedKey = (key: string, known: string[]) => (containsSecret(key, known) ? `sha1:${createHash("sha1").update(key).digest("hex").slice(0, 16)}` : key);

/** normalize → label → save for a batch of recorded exchanges. */
async function processExchanges(job: DiscoveryJob, exchanges: RawExchange[], ss: StorageState, appOrigin: string, deps: Deps, discoveredBy: NonNullable<Action["discoveredBy"]>): Promise<void> {
  job.emit({ type: "phase", phase: "normalize" });
  const clusters = clusterExchanges(exchanges, appOrigin);
  job.emit({ type: "progress", phase: "normalize", done: clusters.length, message: `${exchanges.length} requests → ${clusters.length} distinct endpoints` });
  check(job);

  job.emit({ type: "phase", phase: "label" });
  /** Session values (cookies, localStorage, keys): any captured constant holding one is replayed from a recipe, not stored. */
  const sessionKnown = expandSecrets(deps.vault.values());
  const catalog = await deps.store.load();
  const index = new CatalogIndex(catalog.actions);
  const byOperationId = new Map<string, Action>();
  const byCaptureKey = new Map<string, Action>();
  /** action id → the endpoint (captureKey) its private binding replays; an action's private binding belongs to one endpoint */
  const owner = new Map<string, string>();
  for (const a of catalog.actions) for (const b of a.bindings) {
    if (b.source.type !== "capture") byOperationId.set(b.source.operationId, a);
    if (b.captureKey) byCaptureKey.set(b.captureKey, a);
    if (b.kind === "private") owner.set(a.id, b.captureKey ?? "");
  }
  /** An id this endpoint may use: its own, or one no action has and no other endpoint claimed in this run. */
  const freeId = (base: string, key: string) => {
    const free = (id: string) => owner.get(id) === key || (!owner.has(id) && !index.get(id));
    if (free(base)) return base;
    for (let n = 1; ; n++) { const id = n === 1 ? `${base}App` : `${base}App${n}`; if (free(id)) return id; }
  };

  const results: { action: Action; captures: Capture[] }[] = [];
  let done = 0;
  let failures = 0;
  let firstError = "";
  await mapLimit(clusters, 4, async (c) => {
    check(job);
    const key = storedKey(c.key, sessionKnown);
    const candidates = index.search(words(c), { visibility: "public", limit: 5 });
    let label: Label | null;
    try {
      label = await labelCluster(c, candidates, deps.client, sessionKnown);
    } catch (e) {
      failures++;
      const why = modelErrorText(e);
      firstError ||= why;
      job.emit({ type: "progress", phase: "label", done: ++done, total: clusters.length, message: `${c.method} ${c.pathTemplate} → labelling failed: ${why}` });
      return;
    }
    done++;
    job.emit({ type: "progress", phase: "label", done, total: clusters.length, message: label ? `${c.method} ${c.pathTemplate} → ${label.name}` : `${c.method} ${c.pathTemplate} → skipped (not a business action)` });
    if (!label) return;

    // Decide the action id and claim it before any await, so concurrent clusters never share one.
    let publicMatch = label.sameAsOperationId ? byOperationId.get(label.sameAsOperationId) : undefined;
    const existing = byCaptureKey.get(key);
    if (existing) {
      // Same endpoint seen before: keep its action id (and its replay history) whatever the new label says.
      label.id = existing.id;
      // ...and its resource: writes are verified only by reads of the same resource, so a relabel must not split them.
      label.resource = existing.resource;
      publicMatch = existing.bindings.some((b) => b.kind === "public") ? existing : undefined;
    } else {
      // A public action whose private binding replays another endpoint keeps it; this endpoint becomes its own action.
      if (publicMatch && owner.has(publicMatch.id) && owner.get(publicMatch.id) !== key) publicMatch = undefined;
      if (!publicMatch) label.id = freeId(label.id, key);
    }
    owner.set(publicMatch?.id ?? label.id, key);

    const headers = headerRecipes(c.samples, ss, job.product, key, sessionKnown);
    const known = [...sessionKnown, ...Object.values(headers.vaultValues).filter((v) => v.length >= 6)];
    const captures = c.samples.slice(-3).map((s, i) => captureFrom(s, c.key, i));
    const action = clusterToAction(c, label, { product: job.product, captureIds: captures.map((x) => x.id), recipes: headers.recipes, publicMatch });
    action.discoveredBy = discoveredBy;
    const priv = action.bindings.find((b) => b.kind === "private")!;
    priv.captureKey = key;
    const vaulted: Record<string, string> = { ...headers.vaultValues };
    if (priv.bodyTemplate !== undefined) {
      const sec = bodySecretRecipes(priv.bodyTemplate, ss, job.product, key, known);
      Object.assign(vaulted, sec.vaultValues);
      priv.bodyTemplate = sec.template;
      if (sec.bodySecrets.length) priv.bodySecrets = sec.bodySecrets;
    }
    const url = urlSecretRecipes(priv, c.samples.at(-1)?.url, ss, job.product, key, known);
    Object.assign(vaulted, url.vaultValues);
    priv.pathTemplate = url.pathTemplate;
    if (url.queryTemplate) priv.queryTemplate = url.queryTemplate; else delete priv.queryTemplate;
    if (url.urlSecrets.length) priv.urlSecrets = url.urlSecrets;
    for (const [ref, v] of Object.entries(vaulted)) await deps.vault.set(ref, v);
    results.push({ action, captures });
    job.emit({ type: "action", id: action.id, name: action.name, visibility: action.visibility });
  });
  check(job);
  if (failures && failures === clusters.length) throw new Error(`Labelling failed for every endpoint (${failures}): ${firstError.replace(/\.$/, "")}. Check the model's credentials and MODEL, then run discovery again.`);
  if (failures) job.emit({ type: "log", level: "warn", message: `${failures} of ${clusters.length} endpoints could not be labelled and were left out: ${firstError}` });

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
  job.emit({ type: "error", message: e instanceof Cancelled || job.signal.aborted ? "cancelled" : modelErrorText(e) });
}

export function startDiscovery(opts: { product: string; productUrl: string; mode: "full" | "publicOnly" | "crawl"; maxPages?: number }, deps: Deps): DiscoveryJob {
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
      // No session, no model: read the app's public JavaScript for the internal API hosts its calls use.
      job.emit({ type: "phase", phase: "javascript" });
      const start = appShellUrl(opts.productUrl, appOrigin);
      const read = await readPublicJs(start, deps.fetchText ?? defaultFetchText, {
        maxFiles: JS_MAX_FILES, signal: job.signal,
        onFile: (url, n) => job.emit({ type: "progress", phase: "javascript", done: n, total: JS_MAX_FILES, message: url.split("?")[0] }),
      });
      check(job);
      if (read.failed.length) job.emit({ type: "log", level: "warn", message: `${read.failed.length} of ${read.files} JS files could not be fetched; hosts only they name are missing: ${read.failed.slice(0, 5).join(", ")}${read.failed.length > 5 ? "…" : ""}` });
      const rows = crosscheck((await deps.store.load()).actions, read.hosts);
      job.emit({ type: "progress", phase: "javascript", done: read.files, total: read.files, message: `${read.files} public JS files → ${Object.keys(read.hosts).length} internal API hosts; ${rows.filter((r) => r.hostInPublicJs).length}/${rows.length} private actions call one` });
      for (const r of rows) job.emit({ type: "log", level: "info", message: `${r.hostInPublicJs ? "✓" : "·"} ${r.call}${r.hostInPublicJs ? "" : " (host not named in the public JS)"}` });
      await writeAtomic(join(deps.store.dir, "js-discovery.json"), JSON.stringify({ start: read.start, files: read.files, hosts: read.hosts, privateActions: rows }, null, 2) + "\n");
    }
    if (opts.mode === "crawl") {
      if (!ss || !appOrigin) job.emit({ type: "log", level: "warn", message: "Web session not connected: skipping private discovery. Connect it on the Connect page." });
      else {
        job.emit({ type: "phase", phase: "crawl" });
        const crawled = await (deps.crawlFn ?? crawl)({
          startUrl: appOrigin + "/", storageState: ss, maxPages: opts.maxPages ?? deps.maxPages ?? 60, headless: true, signal: job.signal,
          onPage: (url, n) => job.emit({ type: "progress", phase: "crawl", done: n, total: opts.maxPages ?? deps.maxPages ?? 60, message: url.split("?")[0] }),
          onExchange: (e) => exchanges.push(e),
        });
        check(job);
        // Keep what the app set during the crawl (rotated CSRF cookie, refreshed session): recipes match it and replays send it.
        const fresh = crawled ?? ss;
        if (crawled) await saveStorageState(opts.product, deps.vault, crawled, ss);
        await processExchanges(job, exchanges, fresh, appOrigin, deps, "crawl");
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
        await saveStorageState(product, deps.vault, fresh, ss);
        await processExchanges(job, exchanges, fresh, appOrigin, deps, "recording");
        await finish(job, deps.store, exchanges.length);
      } catch (e) { fail(job, e); }
    },
  };
}

/** Where the app sends a signed-out user: a login subdomain, or a login path on the app host. */
export function loginHostsFor(appOrigin: string): string[] {
  const u = new URL(appOrigin);
  const domain = registrableDomain(appOrigin);
  return [`login.${domain}`, `auth.${domain}`, `accounts.${domain}`, `signin.${domain}`, `${u.host}/login`, `${u.host}/signin`, `${u.host}/sign-in`];
}

/** The model explores the signed-in app under the guard's rules; what it triggered becomes catalog actions. */
export function startExploration(opts: { product: string; budget?: Partial<ExploreBudget>; headless?: boolean }, deps: Deps & { explore?: typeof runExplorer }): DiscoveryJob {
  const ss = loadStorageState(opts.product, deps.vault);
  const appOrigin = deps.vault.get(refs.appOrigin(opts.product));
  if (!ss || !appOrigin) throw new Error("Web session not connected. Connect it on the Connect page first.");
  const job = new DiscoveryJob(opts.product, "exploration");
  jobs.set(job.id, job);
  const budget = { ...DEFAULT_BUDGET, ...opts.budget };
  (async () => {
    job.emit({ type: "phase", phase: "explore" });
    const r = await (deps.explore ?? runExplorer)(
      { appOrigin, storageState: ss, productDomain: registrableDomain(appOrigin), testEmail: process.env.TEST_EMAIL, loginHosts: loginHostsFor(appOrigin), headless: opts.headless ?? false, budget, signal: job.signal },
      { client: deps.client, onStep: (message, steps, tokens) => job.emit({ type: "progress", phase: "explore", done: steps, total: budget.maxSteps, message: `${message} · ${Math.round(tokens / 1000)}k tokens` }) },
    );
    job.emit({ type: "log", level: "info", message: `Exploration ended (${r.stopped}) after ${r.steps} steps, ${r.usage.input + r.usage.output} tokens, ${r.exchanges.length} requests recorded.` });
    if (r.stopped === "session_expired") job.emit({ type: "log", level: "warn", message: "The session expired during exploration: reconnect the web session on the Connect page." });
    // A signed-out or empty browser state (expired, or the browser crashed before it could be read) would replace a
    // session that may still be good: keep the stored one then.
    const usable = r.stopped !== "session_expired" && r.storageState.cookies.length > 0;
    if (usable) await saveStorageState(opts.product, deps.vault, r.storageState, ss);
    else if (r.stopped !== "session_expired") job.emit({ type: "log", level: "warn", message: "The browser's session could not be read at the end; the stored session was kept." });
    if (r.leftovers.length) job.emit({ type: "log", level: "warn", message: `Test objects the explorer created and did not delete: ${r.leftovers.join("; ")}. Delete them in the app.` });
    check(job);
    await processExchanges(job, r.exchanges, usable ? r.storageState : ss, appOrigin, deps, "explorer");
    await finish(job, deps.store, r.exchanges.length);
  })().catch((e) => fail(job, e));
  return job;
}
