import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Vault } from "./vault";
import type { CatalogStore } from "./catalog/store";
import { CatalogIndex } from "./catalog/search";
import { provider, type LlmClient } from "./llm";
import { probeAuth } from "./connect/authProbe";
import { waitForApproval } from "./agent/approvals";
import { startLogin, finishLogin, cancelLogin, sessionStatus, loadStorageState, refs } from "./connect/session";
import { apiKeyProbe, sessionProbe } from "./connect/liveness";
import { openApiToActions } from "./discovery/openapi";
import { getJob, startDiscovery, startExploration, startRecording, type DiscoveryJob } from "./discovery/job";
import { persistJobLog, readJobLog } from "./discovery/jobLog";
import { executeAction } from "./exec/executor";
import { newChat, runAgentTurn, type AgentEvent, type ChatState } from "./agent/loop";
import { productIdFromUrl } from "./config";
import { detectProduct, saveApiKey } from "./connect/setup";
import type { ActivityLog } from "./activity";
import { getWorkspace, listConnections, selectConnection } from "./workspace";

export const HOST = "127.0.0.1";

export type AppDeps = {
  vault: Vault;
  storeFor: (product: string) => CatalogStore;
  client: LlmClient | null;
  anthropicConfigured: () => boolean;
  /** Where chat runs are logged (data/activity.jsonl). Without it nothing is logged. */
  activity?: ActivityLog;
  /** Where Detect saves the team's product (data/workspace.json). Without it nothing is saved. */
  workspaceFile?: string;
  /** Where the latest discovery/recording/exploration log of a product is kept (data/). Without it, logs live in memory only. */
  jobLogFile?: (product: string) => string;
  fetch?: typeof fetch;
  probe?: typeof probeAuth;
  discovery?: { start: typeof startDiscovery; record: typeof startRecording; explore?: typeof startExploration };
};

/** Where `ant auth login` keeps its profile, resolved the way @anthropic-ai/sdk does. */
function anthropicConfigDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  if (env.ANTHROPIC_CONFIG_DIR) return env.ANTHROPIC_CONFIG_DIR;
  if (platform === "win32") {
    if (env.APPDATA) return join(env.APPDATA, "Anthropic");
    return env.USERPROFILE ? join(env.USERPROFILE, "AppData", "Roaming", "Anthropic") : null;
  }
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, "anthropic");
  const home = env.HOME ?? homedir();
  return home ? join(home, ".config", "anthropic") : null;
}

export function anthropicConfigured(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  // Bedrock credentials come from the AWS chain (often an instance role), which cannot be checked without a call.
  if (provider(env) === "bedrock") return Boolean(env.AWS_REGION?.trim());
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) return true;
  const dir = anthropicConfigDir(env, platform);
  return Boolean(dir && existsSync(dir));
}

const PRODUCT_ID = /^[a-z0-9][a-z0-9.-]{0,62}$/;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
class BadRequest extends Error {}
const hostOf = (h: string) => h.replace(/:\d+$/, "").toLowerCase();

const NO_LLM = "The model is not configured: set ANTHROPIC_API_KEY in .env (or run `ant auth login`), then restart the server.";

export function createApp(deps: AppDeps) {
  const app = new Hono();
  const chats = new Map<string, { chat: ChatState; approvals: Map<string, (ok: boolean) => void>; busy?: boolean }>();
  const recordings = new Map<string, () => Promise<void>>();
  /** Jobs started through this app (injected starters in tests don't use the module registry). */
  const jobs = new Map<string, DiscoveryJob>();
  /** Products whose discovery (of any kind) ended done here: kept in memory, and as a marker beside the job log so it survives a restart and a later cancelled job. */
  const discoveredHere = new Set<string>();
  const doneMarker = (product: string) => deps.jobLogFile ? deps.jobLogFile(product).replace(/\.json$/, "") + ".done" : null;
  const markDone = (product: string) => {
    discoveredHere.add(product);
    const m = doneMarker(product);
    if (m) try { mkdirSync(dirname(m), { recursive: true }); writeFileSync(m, new Date().toISOString() + "\n"); } catch { /* the in-memory mark still holds */ }
  };
  const lastJobs = { get: (id: string) => jobs.get(id), set: (id: string, job: DiscoveryJob) => {
    jobs.set(id, job);
    if (deps.jobLogFile) persistJobLog(job, deps.jobLogFile(job.product));
    if (job.events.some((e) => e.type === "done")) markDone(job.product);
    else job.subscribe((e) => { if (e.type === "done") markDone(job.product); });
  } };
  const disc = deps.discovery ?? { start: startDiscovery, record: startRecording };
  const storeFor = (product: string) => {
    if (!PRODUCT_ID.test(product ?? "") || product.includes("..")) throw new BadRequest(`invalid product id "${product}"`);
    return deps.storeFor(product);
  };
  const jobDeps = (product: string) => ({ vault: deps.vault, store: storeFor(product), client: deps.client! });

  app.onError((e, c) => c.json({ error: e.message }, e instanceof BadRequest ? 400 : 500));

  // Local-only API: refuse other Host names (DNS rebinding), cross-site Origins, non-JSON bodies and odd product ids.
  app.use("/api/*", async (c, next) => {
    const host = c.req.header("host") ?? new URL(c.req.url).host;
    if (!LOCAL_HOSTS.has(hostOf(host))) return c.json({ error: "forbidden host" }, 403);
    const origin = c.req.header("origin");
    if (origin) {
      let ok = false;
      try { ok = LOCAL_HOSTS.has(new URL(origin).hostname.toLowerCase()) || LOCAL_HOSTS.has(`[${new URL(origin).hostname}]`); } catch { /* bad origin */ }
      if (!ok) return c.json({ error: "forbidden origin" }, 403);
    }
    if (c.req.method === "POST") {
      const ct = c.req.header("content-type") ?? "";
      const hasBody = ct ? true : (await c.req.raw.clone().text()).length > 0;
      if (hasBody && !/^application\/json\b/i.test(ct)) return c.json({ error: "send JSON (content-type: application/json)" }, 415);
    }
    const m = c.req.path.match(/^\/api\/(?:status|catalog|captures|replays)\/([^/]+)/);
    if (m && !PRODUCT_ID.test(m[1])) return c.json({ error: "invalid product id" }, 400);
    await next();
  });


  app.post("/api/probe", async (c) => {
    const { url } = await c.req.json<{ url: string }>();
    if (!url) return c.json({ error: "url is required" }, 400);
    return c.json(await detectProduct({ ...deps, storeFor }, url));
  });

  app.post("/api/connect/apikey", async (c) => {
    const { product, apiKey } = await c.req.json<{ product: string; apiKey: string }>();
    if (!product || !apiKey?.trim()) return c.json({ error: "product and apiKey are required" }, 400);
    const r = await saveApiKey({ ...deps, storeFor }, product, apiKey);
    return r.ok ? c.json(r) : c.json(r, 400);
  });

  app.post("/api/connect/login/start", async (c) => {
    const { product, loginUrl } = await c.req.json<{ product: string; loginUrl: string }>();
    try { new URL(loginUrl); } catch { throw new BadRequest(`Not a valid login URL: "${loginUrl}". Use a full address such as https://login.example.com/`); }
    return c.json(await startLogin(product, loginUrl, undefined, loadStorageState(product, deps.vault)));
  });
  app.post("/api/connect/login/finish", async (c) => {
    const { loginId } = await c.req.json<{ loginId: string }>();
    return c.json(await finishLogin(loginId, deps.vault));
  });
  app.post("/api/connect/login/cancel", async (c) => {
    const { loginId } = await c.req.json<{ loginId: string }>();
    await cancelLogin(loginId);
    return c.json({ ok: true });
  });
  app.post("/api/connect/forget", async (c) => {
    const { product, what } = await c.req.json<{ product: string; what: "apiKey" | "session" }>();
    if (what === "apiKey") await deps.vault.delete(refs.apiKey(product));
    // The session and everything captured from it: header, body and URL secrets would otherwise be replayed for the next account.
    else await deps.vault.deleteWhere((r) => r === refs.storageState(product) || r === refs.appOrigin(product) || r.startsWith(refs.sessionPrefix(product)));
    return c.json({ ok: true });
  });

  // "Connected" only says a session is saved; the probe asks the app whether it still accepts it (cached 60s per session).
  const liveness = sessionProbe({ exec: (a, product) => executeAction(a, {}, { vault: deps.vault, product, prefer: "private", fetch: deps.fetch }) });
  const sessionOf = async (p: string) => {
    const s = sessionStatus(p, deps.vault);
    if (!s.connected) return s;
    const l = await liveness.check(p, deps.vault.get(refs.storageState(p)) ?? "", (await storeFor(p).load()).actions);
    return { ...s, alive: l.alive, ...(l.reason ? { aliveReason: l.reason } : {}), checkedAt: l.checkedAt };
  };
  // The saved API key is tested too: Brevo refuses calls from IPs not in its Authorised IPs list, and Connect says which IP.
  const keyCheck = apiKeyProbe({ exec: (a, product) => executeAction(a, {}, { vault: deps.vault, product, prefer: "public", fetch: deps.fetch }) });
  const apiKeyOf = async (p: string, recheck = false) => {
    if (recheck) keyCheck.forget(p);
    const key = deps.vault.get(refs.apiKey(p));
    return key ? { apiKeyCheck: await keyCheck.check(p, createHash("sha256").update(key).digest("hex"), (await storeFor(p).load()).actions) } : {};
  };
  const statusOf = async (p: string, recheck = false) => ({ apiKey: deps.vault.has(refs.apiKey(p)), ...(await apiKeyOf(p, recheck)), session: await sessionOf(p), anthropic: deps.anthropicConfigured(),
    // Set in Docker: where the in-container browser can be watched and used (noVNC). The URL carries the noVNC password:
    // like the rest of this unauthenticated API, it is only safe while the port is published on loopback (see README).
    viewerUrl: process.env.VIEWER_URL || null });
  app.get("/api/status/:product", async (c) => c.json(await statusOf(c.req.param("product"), c.req.query("recheck") === "1")));

  app.get("/api/workspace", (c) => c.json((deps.workspaceFile && getWorkspace(deps.workspaceFile)) || { product: null }));

  const countsOf = async (p: string) => {
    const n = { public: 0, private: 0, both: 0 };
    for (const a of (await storeFor(p).load()).actions) n[a.visibility]++;
    return n;
  };
  app.get("/api/connections", async (c) => {
    const all = deps.workspaceFile ? listConnections(deps.workspaceFile) : [];
    return c.json({ connections: await Promise.all(all.map(async (w) => ({ ...w, status: await statusOf(w.product), catalog: await countsOf(w.product) }))) });
  });
  app.post("/api/connections/select", async (c) => {
    const { product } = await c.req.json<{ product: string }>();
    if (!deps.workspaceFile || !product || !(await selectConnection(deps.workspaceFile, product))) return c.json({ error: "no such connection: detect it first" }, 404);
    return c.json({ ok: true, product });
  });

  app.get("/api/dashboard", async (c) => {
    const ws = deps.workspaceFile ? getWorkspace(deps.workspaceFile) : null;
    let catalog: { public: number; private: number; both: number } | null = null;
    if (ws) {
      catalog = { public: 0, private: 0, both: 0 };
      for (const a of (await storeFor(ws.product).load()).actions) catalog[a.visibility]++;
    }
    const mine = deps.activity?.list() ?? [];
    // Step 2 is done by a discovery run on this machine, not by the catalog that ships in the repo.
    const marker = ws ? doneMarker(ws.product) : null;
    const discovered = Boolean(ws && (discoveredHere.has(ws.product) || (marker && existsSync(marker))
      || (deps.jobLogFile && readJobLog(deps.jobLogFile(ws.product))?.events.at(-1)?.type === "done")));
    return c.json({
      status: ws ? await statusOf(ws.product) : null, catalog, discovered,
      activity: { total: mine.length, verified: mine.filter((e) => e.verified).length, failed: mine.filter((e) => !e.ok && !e.blocked && !e.declined && !e.evidence).length, blocked: mine.filter((e) => e.blocked).length, declined: mine.filter((e) => e.declined).length, recent: mine.slice(0, 10) },
    });
  });

  const sse = (c: any, job: DiscoveryJob) => streamSSE(c, async (stream) => {
    let i = 0;
    await new Promise<void>((resolve) => {
      const flush = async () => {
        while (i < job.events.length) await stream.writeSSE({ data: JSON.stringify(job.events[i++]) });
        if (job.finished) resolve();
      };
      let chain = flush();
      const unsub = job.subscribe(() => { chain = chain.then(flush); });
      stream.onAbort(() => { unsub(); resolve(); });
      chain.then(() => { if (job.finished) { unsub(); resolve(); } });
    });
  });

  app.post("/api/discovery", async (c) => {
    const { product, productUrl, mode, maxPages } = await c.req.json<{ product?: string; productUrl: string; mode?: "full" | "publicOnly" | "crawl"; maxPages?: number }>();
    const p = product ?? productIdFromUrl(productUrl);
    // full (public spec + public JavaScript) and publicOnly need neither a session nor the model; the signed-in crawl labels with the model.
    if (mode === "crawl" && !deps.client) return c.json({ error: NO_LLM }, 400);
    const job = disc.start({ product: p, productUrl, mode: mode ?? "full", maxPages }, jobDeps(p));
    lastJobs.set(job.id, job);
    return c.json({ jobId: job.id });
  });
  app.get("/api/discovery/:jobId/events", (c) => {
    const job = getJob(c.req.param("jobId")) ?? lastJobs.get(c.req.param("jobId"));
    if (!job) return c.json({ error: "unknown job" }, 404);
    return sse(c, job);
  });
  app.get("/api/discovery/last/:product", (c) => c.json((deps.jobLogFile && readJobLog(deps.jobLogFile(c.req.param("product")))) || { events: [] }));
  app.post("/api/discovery/:jobId/cancel", (c) => {
    getJob(c.req.param("jobId"))?.cancel();
    return c.json({ ok: true });
  });

  /** Token cap per allowed step: 120 steps → 1.5M tokens, the default budget. */
  const TOKENS_PER_STEP = 12_500;
  /** The model explores the signed-in app. Consent is explicit: it acts in the user's real account (mc-test- data only). */
  app.post("/api/explore", async (c) => {
    const { product, consent, maxSteps } = await c.req.json<{ product: string; consent?: boolean; maxSteps?: number }>();
    if (consent !== true) return c.json({ error: "Exploration acts in your signed-in account: confirm consent first." }, 400);
    if (!deps.client) return c.json({ error: NO_LLM }, 400);
    const steps = Number.isInteger(maxSteps) && maxSteps! > 0 ? Math.min(maxSteps!, 300) : undefined;
    try {
      const job = (disc.explore ?? startExploration)({ product, ...(steps ? { budget: { maxSteps: steps, maxTokens: steps * TOKENS_PER_STEP } } : {}) }, jobDeps(product));
      lastJobs.set(job.id, job);
      return c.json({ jobId: job.id });
    } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  });

  app.post("/api/record/start", async (c) => {
    const { product } = await c.req.json<{ product: string }>();
    if (!deps.client) return c.json({ error: NO_LLM }, 400);
    const { job, stop } = await disc.record(product, jobDeps(product));
    lastJobs.set(job.id, job);
    recordings.set(job.id, stop);
    return c.json({ jobId: job.id });
  });
  app.post("/api/record/stop", async (c) => {
    const { jobId } = await c.req.json<{ jobId: string }>();
    const stop = recordings.get(jobId);
    if (!stop) return c.json({ error: "unknown recording" }, 404);
    recordings.delete(jobId);
    void stop();
    return c.json({ ok: true });
  });

  app.get("/api/catalog/:product", async (c) => c.json(await storeFor(c.req.param("product")).load()));
  app.get("/api/captures/:product/:id", async (c) => {
    const cap = await storeFor(c.req.param("product")).getCapture(c.req.param("id"));
    return cap ? c.json(cap) : c.json({ error: "not found" }, 404);
  });
  app.get("/api/replays/:product/:runId", async (c) => {
    const r = await storeFor(c.req.param("product")).getReplay(c.req.param("runId"));
    return r ? c.json(r) : c.json({ error: "not found" }, 404);
  });

  app.post("/api/chats", async (c) => {
    const { product } = await c.req.json<{ product: string }>();
    const chat = newChat(product);
    chats.set(chat.id, { chat, approvals: new Map() });
    return c.json({ chatId: chat.id });
  });
  app.post("/api/chats/:id/messages", async (c) => {
    const entry = chats.get(c.req.param("id"));
    if (!entry) return c.json({ error: "unknown chat" }, 404);
    if (!deps.client) return c.json({ error: NO_LLM }, 400);
    // One turn at a time per chat: a second turn would interleave with the first in chat.messages and break its tool_use / tool_result pairs.
    if (entry.busy) return c.json({ error: "This chat is still answering the previous message. Wait for it to finish." }, 409);
    entry.busy = true;
    let streaming = false;
    try {
      const { text } = await c.req.json<{ text: string }>();
      const { chat } = entry;
      const store = storeFor(chat.product);
      const catalogActions = (await store.load()).actions;
      const index = new CatalogIndex(catalogActions);
      streaming = true;
      return streamSSE(c, async (stream) => {
        try {
          let chain = Promise.resolve();
          const emit = (e: AgentEvent) => { chain = chain.then(() => stream.writeSSE({ data: JSON.stringify(e) })); recordActivity(e); };
          // Activity is written off the stream's chain, so a slow or failing disk never delays or breaks the chat.
          const calls = new Map<string, { actionId: string; binding?: "public" | "private" }>();
          const writes: Promise<void>[] = [];
          const recordActivity = (e: AgentEvent) => {
            const log = deps.activity;
            if (!log) return;
            const write = (f: () => Promise<void>) => { writes.push(f().catch((err) => console.error(`activity log: ${(err as Error).message}`))); };
            if (e.type === "tool_call" && e.name === "execute_action") {
              const i = (e.input ?? {}) as { action_id?: unknown; binding?: unknown };
              calls.set(e.id, { actionId: String(i.action_id ?? ""), binding: i.binding === "public" || i.binding === "private" ? i.binding : undefined });
            } else if (e.type === "tool_result" && calls.has(e.id)) {
              const call = calls.get(e.id)!;
              calls.delete(e.id);
              // An id outside the catalog is model text: never log it verbatim.
              const known = catalogActions.find((a) => a.id === call.actionId);
              write(() => log.append({
                at: new Date().toISOString(), chatId: chat.id, actionId: known ? call.actionId : "(unknown)",
                actionName: known ? known.name : "(unknown action)",
                ...(call.binding ? { binding: call.binding } : {}), ok: !e.isError, ...(e.runId ? { runId: e.runId } : {}), verified: false, ...(e.blocked ? { blocked: true } : {}), ...(e.declined ? { declined: true } : {}),
              }));
            } else if (e.type === "verified") { write(() => log.markVerified(e.writeRunId)); write(() => log.markEvidence(e.readRunId)); }
          };
          // Before the stream ends, give the turn's activity writes a moment to land (the side panel reloads right after),
          // but never hold the chat on a hung disk.
          const settleActivity = async () => {
            await chain;
            await Promise.race([Promise.all(writes), new Promise((r) => setTimeout(r, 1500))]);
          };
          await runAgentTurn(chat, text, {
            client: deps.client!, index, store, emit,
            exec: (a, p, prefer) => executeAction(a, p, { vault: deps.vault, product: chat.product, prefer, fetch: deps.fetch }),
            secrets: () => deps.vault.values(),
            approve: ({ id }) => waitForApproval(entry.approvals, id, (expiredId) => emit({ type: "approval_expired", id: expiredId })),
          });
          await settleActivity();
        } finally {
          entry.busy = false;
        }
      });
    } finally {
      if (!streaming) entry.busy = false;
    }
  });
  app.post("/api/chats/:id/approvals/:toolId", async (c) => {
    const entry = chats.get(c.req.param("id"));
    const resolve = entry?.approvals.get(c.req.param("toolId"));
    if (!resolve) return c.json({ error: "no pending approval" }, 404);
    const { approve } = await c.req.json<{ approve: boolean }>();
    entry!.approvals.delete(c.req.param("toolId"));
    resolve(Boolean(approve));
    return c.json({ ok: true });
  });

  return app;
}
