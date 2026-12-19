import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Vault } from "./vault";
import type { CatalogStore } from "./catalog/store";
import { CatalogIndex } from "./catalog/search";
import { provider, type LlmClient } from "./llm";
import { probeAuth } from "./connect/authProbe";
import { startLogin, finishLogin, cancelLogin, sessionStatus, refs } from "./connect/session";
import { openApiToActions } from "./discovery/openapi";
import { getJob, startDiscovery, startExploration, startRecording, type DiscoveryJob } from "./discovery/job";
import { executeAction } from "./exec/executor";
import { newChat, runAgentTurn, type AgentEvent, type ChatState } from "./agent/loop";
import { productIdFromUrl } from "./config";
import { authRoutes, requireSession, type AuthEnv } from "./auth/routes";
import { Sessions } from "./auth/sessions";
import type { UserStore } from "./auth/users";
import { routeAccess } from "./auth/permissions";

export const HOST = "127.0.0.1";

export type AppDeps = {
  vault: Vault;
  storeFor: (product: string) => CatalogStore;
  client: LlmClient | null;
  anthropicConfigured: () => boolean;
  users: UserStore;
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

const NO_LLM = "Claude is not configured: set ANTHROPIC_API_KEY in .env (or run `ant auth login`), then restart the server.";

export function createApp(deps: AppDeps) {
  const app = new Hono<AuthEnv>();
  const chats = new Map<string, { chat: ChatState; ownerId: string; approvals: Map<string, (ok: boolean) => void>; busy?: boolean }>();
  const recordings = new Map<string, () => Promise<void>>();
  /** Jobs started through this app (injected starters in tests don't use the module registry). */
  const lastJobs = new Map<string, DiscoveryJob>();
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

  const sessions = new Sessions();
  app.use("/api/*", requireSession(deps.users, sessions));
  app.use("/api/*", async (c, next) => {
    const access = routeAccess(c.req.method, c.req.path);
    if (access === "admin" && c.get("user")?.role !== "admin") return c.json({ error: "admins only" }, 403);
    await next();
  });
  app.route("/", authRoutes(deps.users, sessions));

  app.post("/api/probe", async (c) => {
    const { url } = await c.req.json<{ url: string }>();
    if (!url) return c.json({ error: "url is required" }, 400);
    const r = await (deps.probe ?? probeAuth)(url, deps.fetch ? { fetch: deps.fetch } : {});
    const actions = r.specs.flatMap((s) => openApiToActions(s, { product: r.product }));
    if (actions.length) await storeFor(r.product).upsertActions(actions);
    return c.json({ product: r.product, methods: r.methods, specUrls: r.specUrls, publicActions: actions.length });
  });

  app.post("/api/connect/apikey", async (c) => {
    const { product, apiKey } = await c.req.json<{ product: string; apiKey: string }>();
    if (!product || !apiKey?.trim()) return c.json({ error: "product and apiKey are required" }, 400);
    const ref = refs.apiKey(product);
    const previous = deps.vault.get(ref);
    await deps.vault.set(ref, apiKey.trim());
    // Validate with the simplest documented read: no required params, no path variables.
    const catalog = await storeFor(product).load();
    const probe = catalog.actions
      .filter((a) => a.verb === "read")
      .map((a) => ({ a, b: a.bindings.find((b) => b.kind === "public") }))
      .filter((x) => x.b && !x.b.pathTemplate.includes("{") && !(x.b.inputSchema.required ?? []).length)
      .sort((x, y) => x.b!.pathTemplate.length - y.b!.pathTemplate.length)[0];
    if (!probe) return c.json({ ok: true, validatedWith: null, note: "Saved. No parameter-free read action to validate with yet." });
    const r = await executeAction(probe.a, {}, { vault: deps.vault, product, prefer: "public", fetch: deps.fetch });
    if (r.error?.code === "AUTH") {
      if (previous) await deps.vault.set(ref, previous); else await deps.vault.delete(ref);
      return c.json({ ok: false, error: r.error.message }, 400);
    }
    return c.json({ ok: true, validatedWith: probe.a.id, ...(r.ok ? {} : { note: `Saved, but the check call returned ${r.error?.code}: ${r.error?.message}` }) });
  });

  app.post("/api/connect/login/start", async (c) => {
    const { product, loginUrl } = await c.req.json<{ product: string; loginUrl: string }>();
    try { new URL(loginUrl); } catch { throw new BadRequest(`Not a valid login URL: "${loginUrl}". Use a full address such as https://login.example.com/`); }
    return c.json(await startLogin(product, loginUrl));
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

  app.get("/api/status/:product", (c) => {
    const p = c.req.param("product");
    return c.json({ apiKey: deps.vault.has(refs.apiKey(p)), session: sessionStatus(p, deps.vault), anthropic: deps.anthropicConfigured(),
      // Set in Docker: where the in-container browser can be watched and used (noVNC).
      viewerUrl: process.env.VIEWER_URL || null });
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
    const { product, productUrl, mode, maxPages } = await c.req.json<{ product?: string; productUrl: string; mode?: "full" | "publicOnly"; maxPages?: number }>();
    const p = product ?? productIdFromUrl(productUrl);
    if ((mode ?? "full") === "full" && !deps.client) return c.json({ error: NO_LLM }, 400);
    const job = disc.start({ product: p, productUrl, mode: mode ?? "full", maxPages }, jobDeps(p));
    lastJobs.set(job.id, job);
    return c.json({ jobId: job.id });
  });
  app.get("/api/discovery/:jobId/events", (c) => {
    const job = getJob(c.req.param("jobId")) ?? lastJobs.get(c.req.param("jobId"));
    if (!job) return c.json({ error: "unknown job" }, 404);
    return sse(c, job);
  });
  app.post("/api/discovery/:jobId/cancel", (c) => {
    getJob(c.req.param("jobId"))?.cancel();
    return c.json({ ok: true });
  });

  /** Token cap per allowed step: 120 steps → 1.5M tokens, the default budget. */
  const TOKENS_PER_STEP = 12_500;
  /** Claude explores the signed-in app. Consent is explicit: it acts in the user's real account (mc-test- data only). */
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
    chats.set(chat.id, { chat, ownerId: c.get("user").id, approvals: new Map() });
    return c.json({ chatId: chat.id });
  });
  app.post("/api/chats/:id/messages", async (c) => {
    const entry = chats.get(c.req.param("id"));
    if (!entry) return c.json({ error: "unknown chat" }, 404);
    if (entry.ownerId !== c.get("user").id) return c.json({ error: "not your chat" }, 403);
    if (!deps.client) return c.json({ error: NO_LLM }, 400);
    // One turn at a time per chat: a second turn would interleave with the first in chat.messages and break its tool_use / tool_result pairs.
    if (entry.busy) return c.json({ error: "This chat is still answering the previous message. Wait for it to finish." }, 409);
    const user = c.get("user");
    entry.busy = true;
    let streaming = false;
    try {
      const { text } = await c.req.json<{ text: string }>();
      const { chat } = entry;
      const store = storeFor(chat.product);
      const index = new CatalogIndex((await store.load()).actions);
      streaming = true;
      return streamSSE(c, async (stream) => {
        try {
          let chain = Promise.resolve();
          const emit = (e: AgentEvent) => { chain = chain.then(() => stream.writeSSE({ data: JSON.stringify(e) })); };
          await runAgentTurn(chat, text, {
            client: deps.client!, index, store, emit,
            exec: (a, p, prefer) => executeAction(a, p, { vault: deps.vault, product: chat.product, prefer, fetch: deps.fetch }),
            secrets: () => deps.vault.values(),
            allowed: (a, method) => user.role === "admin" || !(["delete", "send"].includes(a.verb) || method === "DELETE") ? null : "this action needs an admin: ask an admin to run it",
            approve: ({ id }) => new Promise<boolean>((resolve) => {
              entry.approvals.set(id, resolve);
              setTimeout(() => { if (entry.approvals.delete(id)) resolve(false); }, 5 * 60_000);
            }),
          });
          await chain;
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
    if (entry && entry.ownerId !== c.get("user").id) return c.json({ error: "not your chat" }, 403);
    const resolve = entry?.approvals.get(c.req.param("toolId"));
    if (!resolve) return c.json({ error: "no pending approval" }, 404);
    const { approve } = await c.req.json<{ approve: boolean }>();
    entry!.approvals.delete(c.req.param("toolId"));
    resolve(Boolean(approve));
    return c.json({ ok: true });
  });

  return app;
}
