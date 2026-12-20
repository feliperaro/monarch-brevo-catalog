import { test, expect, beforeEach } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDiscovery, startRecording, type DiscoveryJob } from "../../server/discovery/job";
import { CatalogStore } from "../../server/catalog/store";
import { Vault } from "../../server/vault";
import type { LlmClient } from "../../server/llm";
import { exchanges, storageState } from "../fixtures/exchanges";

const mini = JSON.parse(readFileSync("tests/fixtures/openapi-mini.json", "utf8"));
const label = (over: object) => ({ isBusinessAction: true, id: "x.y", name: "X", description: "d", resource: "x", verb: "read", sameAsOperationId: null, params: [], ...over });
const fakeClient = {
  beta: { messages: { create: async () => { throw new Error("unused"); } } },
  messages: {
    parse: async (p: any) => {
      const u: string = p.messages[0].content;
      if (u.includes("/api/segments")) return { stop_reason: "end_turn", parsed_output: label({ id: "segments.create", name: "Create a segment", verb: "create", resource: "segments", params: [{ name: "name", in: "body", pointer: "/name", description: "n", required: true }] }) };
      if (u.includes("/api/lists/{id}")) return { stop_reason: "end_turn", parsed_output: label({ id: "lists.get", sameAsOperationId: "contacts_getLists", params: [{ name: "listId", in: "path", pointer: "listId", description: "", required: true }] }) };
      return { stop_reason: "end_turn", parsed_output: label({ isBusinessAction: false }) };
    },
  },
} as unknown as LlmClient;

let dir: string, store: CatalogStore, vault: Vault, deps: any;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "job-"));
  store = new CatalogStore(join(dir, "catalog"), "brevo");
  vault = await Vault.open(join(dir, "v.enc"), randomBytes(32));
  await vault.set("brevo:storageState", JSON.stringify(storageState));
  await vault.set("brevo:appOrigin", "https://app.brevo.com");
  deps = {
    vault, store, client: fakeClient,
    findSpecs: async () => ({ urls: ["https://developers.brevo.com/openapi.json"], specs: [mini] }),
    crawlFn: async (o: any) => { o.onPage("https://app.brevo.com/", 1); exchanges.forEach(o.onExchange); },
  };
});

const finished = (job: DiscoveryJob) => new Promise<void>((resolve) => {
  if (job.finished) return resolve();
  job.subscribe((e) => { if (e.type === "done" || e.type === "error") resolve(); });
});
const readCaptures = () => {
  const d = join(dir, "catalog", "captures");
  return existsSync(d) ? readdirSync(d).map((f) => readFileSync(join(d, f), "utf8")).join("\n") : "";
};

test("full run emits phases in order and saves public, private and both actions with redacted captures", async () => {
  const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "crawl" }, deps);
  await finished(job);
  expect(job.events.filter((e) => e.type === "phase").map((e: any) => e.phase)).toEqual(["public", "crawl", "normalize", "label", "save"]);
  const c = await store.load();
  const seg = c.actions.find((a) => a.id === "segments.create")!;
  expect(seg.visibility).toBe("private");
  expect(seg.bindings[0].source.type === "capture" && seg.bindings[0].source.captureIds.length).toBeGreaterThan(0);
  expect(c.actions.find((a) => a.id === "contacts.getLists")!.visibility).toBe("both");
  expect(c.actions.filter((a) => a.visibility === "public").length).toBe(4);
  const caps = readCaptures();
  expect(caps).toContain("/api/segments");
  for (const secret of ["abc123xsrfvalue", "s3ss10n", "Zx9vQ2LmN8pR4tY7wK1s"]) expect(caps).not.toContain(secret);
  expect(job.events.at(-1)).toMatchObject({ type: "done", counts: { public: 4, private: 1, both: 1 } });
});

test("header-recipe secrets go to the vault, never to the catalog", async () => {
  const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "crawl" }, deps);
  await finished(job);
  const seg = (await store.load()).actions.find((a) => a.bindings.some((b) => b.pathTemplate === "/api/segments"))!.bindings.find((b) => b.kind === "private")!;
  const rec = seg.auth.type === "session" ? seg.auth.headers.find((h) => h.name === "x-app-token")! : undefined;
  expect(rec?.source.kind).toBe("vault");
  expect(vault.get((rec!.source as { ref: string }).ref)).toBe("Zx9vQ2LmN8pR4tY7wK1s");
  expect(readFileSync(join(dir, "catalog", "catalog.json"), "utf8")).not.toContain("Zx9vQ2LmN8pR4tY7wK1s");
});

test("publicOnly mode skips the crawl; no session also skips it with a warning", async () => {
  const a = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "publicOnly" }, deps);
  await finished(a);
  expect(a.events.filter((e) => e.type === "phase").map((e: any) => e.phase)).toEqual(["public", "save"]);
  await vault.delete("brevo:storageState");
  const b = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "crawl" }, deps);
  await finished(b);
  expect(b.events.some((e) => e.type === "log" && e.level === "warn" && /not connected/i.test(e.message))).toBe(true);
});

test("cancel stops the job and emits error 'cancelled'", async () => {
  deps.crawlFn = (o: any) => new Promise<void>((resolve) => o.signal.addEventListener("abort", () => resolve()));
  const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "crawl" }, deps);
  await new Promise((r) => setTimeout(r, 50));
  job.cancel();
  await finished(job);
  expect(job.events.at(-1)).toMatchObject({ type: "error", message: "cancelled" });
});

test("guided recording: stop() processes what was recorded and refreshes the session", async () => {
  let sink: any;
  deps.recordFn = async (o: any) => { sink = o.onExchange; return { stop: async () => ({ ...storageState, cookies: [...storageState.cookies, { ...storageState.cookies[1], name: "fresh", value: "f1" }] }) }; };
  const { job, stop } = await startRecording("brevo", deps);
  exchanges.forEach((e) => sink(e));
  await stop();
  await finished(job);
  expect(job.events.filter((e) => e.type === "phase").map((e: any) => e.phase)).toEqual(["record", "normalize", "label", "save"]);
  expect((await store.load()).actions.some((a) => a.id === "segments.create")).toBe(true);
  expect(vault.get("brevo:storageState")).toContain("fresh");
});

test("saved captures carry request test values and response shapes only", async () => {
  const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "crawl" }, deps);
  await finished(job);
  const d = join(dir, "catalog", "captures");
  const caps = readdirSync(d).map((f) => JSON.parse(readFileSync(join(d, f), "utf8")));
  expect(caps.length).toBeGreaterThan(0);
  for (const cap of caps) {
    expect(JSON.stringify(cap.response.bodySample ?? null)).not.toMatch(/Newsletter|VIP|Openers|Clickers/);
    expect(JSON.stringify(cap.request.body ?? null)).not.toMatch(/Openers|Clickers/);
  }
  const seg = caps.find((c) => c.request.url.endsWith("/api/segments"));
  expect(seg.response.bodySample).toEqual({ id: "<integer>", name: "<string>" });
});

test("exploration saves private actions marked discoveredBy explorer and warns about leftovers", async () => {
  const { startExploration } = await import("../../server/discovery/job");
  const job = startExploration({ product: "brevo" }, { ...deps, explore: async () => ({ exchanges, storageState, leftovers: ["991"], steps: 9, usage: { input: 1, output: 1 }, stopped: "finished" as const }) });
  await finished(job);
  expect(job.events.filter((e) => e.type === "phase").map((e: any) => e.phase)).toEqual(["explore", "normalize", "label", "save"]);
  const priv = (await store.load()).actions.filter((a) => a.visibility !== "public");
  expect(priv.length).toBeGreaterThan(0);
  expect(priv.every((a) => a.discoveredBy === "explorer")).toBe(true);
  expect(job.events.some((e) => e.type === "log" && /991/.test(e.message))).toBe(true);
});

test("crawl marks its private actions discoveredBy crawl", async () => {
  const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "crawl" }, deps);
  await finished(job);
  expect((await store.load()).actions.find((a) => a.id === "segments.create")!.discoveredBy).toBe("crawl");
});

test("an exploration that ends with an empty browser state keeps the saved session (review 2)", async () => {
  const { startExploration } = await import("../../server/discovery/job");
  const before = vault.get("brevo:storageState");
  const job = startExploration({ product: "brevo" }, { ...deps, explore: async () => ({ exchanges, storageState: { cookies: [], origins: [] }, leftovers: [], steps: 1, usage: { input: 1, output: 1 }, stopped: "finished" as const }) });
  await finished(job);
  expect(vault.get("brevo:storageState")).toBe(before);
});

const JS_BUNDLE = 'const A="https://contacts-api-v2.brevo.com";fetch(A+"/lists/get-lists")';
const fetchJs = async (u: string) => (u === "https://app.brevo.com/" ? '<script src="https://mfe.brevo.com/b.js"></script>' : JS_BUNDLE);

test("full discovery needs no session or model: public spec, then the public JavaScript, then the cross-check", async () => {
  await vault.delete("brevo:storageState");
  const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "full" },
    { ...deps, client: null, crawlFn: async () => { throw new Error("must not crawl"); }, fetchText: fetchJs });
  await finished(job);
  expect(job.events.filter((e) => e.type === "phase").map((e: any) => e.phase)).toEqual(["public", "javascript", "save"]);
  expect(job.events.some((e: any) => e.type === "progress" && e.phase === "javascript")).toBe(true);
  expect(job.events.at(-1)!.type).toBe("done");
  const out = JSON.parse(readFileSync(join(store.dir, "js-discovery.json"), "utf8"));
  expect(out).toMatchObject({ start: "https://app.brevo.com/", files: 2, hosts: { "contacts-api-v2.brevo.com": 1 } });
  expect(Array.isArray(out.privateActions)).toBe(true);
});

test("cancel during the JavaScript read ends 'cancelled' and writes no js-discovery.json", async () => {
  let job!: DiscoveryJob, calls = 0;
  job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "full" },
    { ...deps, fetchText: async (u: string) => { if (++calls === 2) job.controller.abort(); return fetchJs(u); } });
  await finished(job);
  expect(job.events.at(-1)).toEqual({ type: "error", message: "cancelled" });
  expect(existsSync(join(store.dir, "js-discovery.json"))).toBe(false);
});

// Final review I1: every writer of the saved state keeps the browser identity finishLogin saved.
const identity = { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/140", platform: "Linux" };
const savedIdentity = () => JSON.parse(vault.get("brevo:storageState")!).identity;

test("a crawl that refreshes the saved state keeps the signed-in browser identity", async () => {
  await vault.set("brevo:storageState", JSON.stringify({ ...storageState, identity }));
  const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "crawl" },
    { ...deps, crawlFn: async (o: any) => { exchanges.forEach(o.onExchange); return { ...storageState }; } });
  await finished(job);
  expect(savedIdentity()).toEqual(identity);
});

test("stopping a recording keeps the signed-in browser identity", async () => {
  await vault.set("brevo:storageState", JSON.stringify({ ...storageState, identity }));
  const { job, stop } = await startRecording("brevo", { ...deps, recordFn: async () => ({ stop: async () => ({ ...storageState }) }) } as any);
  await stop();
  await finished(job);
  expect(savedIdentity()).toEqual(identity);
});

test("an exploration that saves the browser's state keeps the signed-in browser identity", async () => {
  const { startExploration } = await import("../../server/discovery/job");
  await vault.set("brevo:storageState", JSON.stringify({ ...storageState, identity }));
  const job = startExploration({ product: "brevo" }, { ...deps, explore: async () => ({ exchanges, storageState: { ...storageState }, leftovers: [], steps: 1, usage: { input: 1, output: 1 }, stopped: "finished" as const }) });
  await finished(job);
  expect(savedIdentity()).toEqual(identity);
});

// Final review I3: a JavaScript read that cannot load the app shell is an error, not a clean zero.
test("full discovery whose app shell cannot be fetched ends in an error and keeps the existing js-discovery.json", async () => {
  const { writeFileSync, mkdirSync } = await import("node:fs");
  mkdirSync(store.dir, { recursive: true });
  writeFileSync(join(store.dir, "js-discovery.json"), '{"kept":true}\n');
  const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "full" },
    { ...deps, fetchText: async () => { throw new Error("HTTP 403"); } });
  await finished(job);
  const last = job.events.at(-1) as any;
  expect(last.type).toBe("error");
  expect(last.message).toContain("https://app.brevo.com/");
  expect(last.message).toContain("HTTP 403");
  expect(readFileSync(join(store.dir, "js-discovery.json"), "utf8")).toBe('{"kept":true}\n');
});

test("full discovery warns with the number of JS files it could not fetch", async () => {
  const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "full" },
    { ...deps, fetchText: async (u: string) => { if (u.endsWith("b.js")) throw new Error("timeout"); return fetchJs(u); } });
  await finished(job);
  expect(job.events.at(-1)!.type).toBe("done");
  expect(job.events.some((e: any) => e.type === "log" && e.level === "warn" && /1 of 2 JS files could not be fetched/.test(e.message))).toBe(true);
});

test("re-discovering an endpoint keeps its catalogued resource", async () => {
  const first = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "crawl" }, deps);
  await finished(first);
  expect((await store.load()).actions.find((a) => a.id === "segments.create")!.resource).toBe("segments");
  const relabel = {
    ...fakeClient,
    messages: { parse: async (p: any) => {
      const r: any = await fakeClient.messages.parse(p);
      if (r.parsed_output?.id === "segments.create") r.parsed_output = { ...r.parsed_output, id: "segmentsApp.create", resource: "segmentsApp" };
      return r;
    } },
  } as unknown as LlmClient;
  const again = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "crawl" }, { ...deps, client: relabel });
  await finished(again);
  const seg = (await store.load()).actions.find((a) => a.bindings.some((b) => b.pathTemplate === "/api/segments"))!;
  expect(seg.id).toBe("segments.create");
  expect(seg.resource).toBe("segments");
});

/** The shape the Anthropic SDK throws when the account has no credit. */
const noCredit = () => Object.assign(new Error("400 Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."),
  { status: 400, error: { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low" } } });
const NO_CREDIT_TEXT = "The model's account is out of credit. Add credit to the Anthropic account whose key is in .env (Plans & Billing), then try again.";

test("an exploration refused for credit ends with the plain next step, not the raw API text", async () => {
  const { startExploration } = await import("../../server/discovery/job");
  const job = startExploration({ product: "brevo" }, { ...deps, explore: async () => { throw noCredit(); } });
  await finished(job);
  expect(job.events.at(-1)).toEqual({ type: "error", message: NO_CREDIT_TEXT });
});

test("labelling refused for credit says what to do in the step log and in the final error", async () => {
  const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "crawl" }, { ...deps, client: { ...fakeClient, messages: { parse: async () => { throw noCredit(); } } } });
  await finished(job);
  const text = job.events.map((e: any) => e.message ?? "").join("\n");
  expect(text).not.toMatch(/credit balance is too low/);
  expect(text).toContain(`labelling failed: ${NO_CREDIT_TEXT}`);
  expect(job.events.at(-1)).toMatchObject({ type: "error", message: expect.stringContaining(NO_CREDIT_TEXT) });
  expect((job.events.at(-1) as any).message).not.toContain("..");
});
