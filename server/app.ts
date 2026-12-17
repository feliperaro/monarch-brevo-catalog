import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Vault } from "./vault";
import type { CatalogStore } from "./catalog/store";
import { CatalogIndex } from "./catalog/search";
import type { LlmClient } from "./llm";
import { probeAuth } from "./connect/authProbe";
import { startLogin, finishLogin, cancelLogin, sessionStatus, refs } from "./connect/session";
import { openApiToActions } from "./discovery/openapi";
import { getJob, startDiscovery, startRecording, type DiscoveryJob } from "./discovery/job";
import { executeAction } from "./exec/executor";
import { newChat, runAgentTurn, type AgentEvent, type ChatState } from "./agent/loop";
import { productIdFromUrl } from "./config";

export const HOST = "127.0.0.1";

export type AppDeps = {
  vault: Vault;
  storeFor: (product: string) => CatalogStore;
  client: LlmClient | null;
  anthropicConfigured: () => boolean;
  fetch?: typeof fetch;
  probe?: typeof probeAuth;
  discovery?: { start: typeof startDiscovery; record: typeof startRecording };
};

export function anthropicConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || existsSync(join(homedir(), ".config", "anthropic")));
}

const NO_LLM = "Claude is not configured: set ANTHROPIC_API_KEY in .env (or run `ant auth login`), then restart the server.";

export function createApp(deps: AppDeps) {
  const app = new Hono();
  const chats = new Map<string, { chat: ChatState; approvals: Map<string, (ok: boolean) => void> }>();
  const recordings = new Map<string, () => Promise<void>>();
  /** Jobs started through this app (injected starters in tests don't use the module registry). */
  const lastJobs = new Map<string, DiscoveryJob>();
  const disc = deps.discovery ?? { start: startDiscovery, record: startRecording };
  const jobDeps = (product: string) => ({ vault: deps.vault, store: deps.storeFor(product), client: deps.client! });

  app.onError((e, c) => c.json({ error: e.message }, 500));

  app.post("/api/probe", async (c) => {
    const { url } = await c.req.json<{ url: string }>();
    if (!url) return c.json({ error: "url is required" }, 400);
    const r = await (deps.probe ?? probeAuth)(url, deps.fetch ? { fetch: deps.fetch } : {});
    const actions = r.specs.flatMap((s) => openApiToActions(s, { product: r.product }));
    if (actions.length) await deps.storeFor(r.product).upsertActions(actions);
    return c.json({ product: r.product, methods: r.methods, specUrls: r.specUrls, publicActions: actions.length });
  });

  app.post("/api/connect/apikey", async (c) => {
    const { product, apiKey } = await c.req.json<{ product: string; apiKey: string }>();
    if (!product || !apiKey?.trim()) return c.json({ error: "product and apiKey are required" }, 400);
    const ref = refs.apiKey(product);
    const previous = deps.vault.get(ref);
    await deps.vault.set(ref, apiKey.trim());
    // Validate with the simplest documented read: no required params, no path variables.
    const catalog = await deps.storeFor(product).load();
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
    else { await deps.vault.delete(refs.storageState(product)); await deps.vault.delete(refs.appOrigin(product)); }
    return c.json({ ok: true });
  });

  app.get("/api/status/:product", (c) => {
    const p = c.req.param("product");
    return c.json({ apiKey: deps.vault.has(refs.apiKey(p)), session: sessionStatus(p, deps.vault), anthropic: deps.anthropicConfigured() });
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

  app.get("/api/catalog/:product", async (c) => c.json(await deps.storeFor(c.req.param("product")).load()));
  app.get("/api/captures/:product/:id", async (c) => {
    const cap = await deps.storeFor(c.req.param("product")).getCapture(c.req.param("id"));
    return cap ? c.json(cap) : c.json({ error: "not found" }, 404);
  });
  app.get("/api/replays/:product/:runId", async (c) => {
    const r = await deps.storeFor(c.req.param("product")).getReplay(c.req.param("runId"));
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
    const { text } = await c.req.json<{ text: string }>();
    const { chat } = entry;
    const store = deps.storeFor(chat.product);
    const index = new CatalogIndex((await store.load()).actions);
    return streamSSE(c, async (stream) => {
      let chain = Promise.resolve();
      const emit = (e: AgentEvent) => { chain = chain.then(() => stream.writeSSE({ data: JSON.stringify(e) })); };
      await runAgentTurn(chat, text, {
        client: deps.client!, index, store, emit,
        exec: (a, p, prefer) => executeAction(a, p, { vault: deps.vault, product: chat.product, prefer, fetch: deps.fetch }),
        approve: ({ id }) => new Promise<boolean>((resolve) => {
          entry.approvals.set(id, resolve);
          setTimeout(() => { if (entry.approvals.delete(id)) resolve(false); }, 5 * 60_000);
        }),
      });
      await chain;
    });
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
