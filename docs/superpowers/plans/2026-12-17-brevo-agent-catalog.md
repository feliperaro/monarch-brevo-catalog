# Brevo Agent-Ready Catalog Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local web app that takes a product URL (Brevo), discovers public (OpenAPI) and private (captured web-app traffic) business actions into an agent-ready catalog, and lets a fresh Claude agent execute and verify them through chat.

**Architecture:** One TypeScript package. A Hono server owns an encrypted vault, the discovery pipeline (auth probe → OpenAPI ingest → Playwright capture → normalize → Claude labelling → catalog store) and an executor that replays bindings as plain HTTP. A manual Claude tool loop exposes the catalog through three meta-tools. A Vite/React UI has three pages (Connect, Catalog, Chat) fed by REST + SSE.

**Tech Stack:** Node 24, TypeScript (ESM), Hono + @hono/node-server, Playwright, @anthropic-ai/sdk, zod, ajv, minisearch, Vite + React, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-brevo-agent-catalog-design.md`

## Global Constraints

- No password, API key, cookie, CSRF/session token or `storageState` may ever be written outside `data/` (gitignored). `catalog/`, logs, fixtures and test snapshots must pass `npm run check:secrets`.
- Product-agnostic code: no `brevo` string literal under `server/` except in tests/fixtures. Product id = registrable domain label (`https://www.brevo.com` → `brevo`).
- Model: `process.env.MODEL ?? "claude-opus-5-5"`. Chat calls use `client.beta.messages.create` with `betas: ["server-side-fallback-2026-07-01"]`, `fallbacks: "default"`, `output_config: { effort: "medium" }`, `max_tokens: 16000`; check `stop_reason === "refusal"` before reading content. Never send `thinking: {type:"disabled"}`, `budget_tokens`, `temperature`, or forced `tool_choice`.
- Visibility labels are exactly `"public" | "private" | "both"`.
- Private execution is HTTP only (Node `fetch`); Playwright is used only during Connect and Discovery.
- Tool results passed to the model are truncated to 20 000 characters with `truncated: true`.
- Executor timeouts: 30 s per request.
- Write commits are frequent; every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Session expired mid-chat**: a private call answered by a 200 `text/html` login page (or a 401/403/redirect to the login host) must surface `SESSION_EXPIRED` with "reconnect on the Connect page", never be reported as success. Test in Task 9.
2. **Secrets hiding in odd places**: a token in a URL query string, a nested JSON body field named `csrfToken`, a `Set-Cookie` header, or the literal vault values must be redacted from captures and replays. Tests in Task 3.
3. **Re-running discovery**: a second run must merge by action id, without duplicating actions and without wiping replay history or `verified` status. Test in Task 2.
4. **Agent passes incomplete or ill-typed params** ("add him to the Newsletter list" without a list id): `execute_action` returns `VALIDATION` listing the missing/invalid fields so the agent can look the id up, and makes no HTTP call. Test in Task 9.
5. **Brevo API key rejected** (wrong key, or Brevo's "unrecognised IP address" 401): surface `AUTH` with the server's message and where to manage the key / authorised IPs, not a generic HTTP error. Test in Task 9.

---

## File Structure

```
server/
  index.ts              # Hono app + node server bootstrap (Task 12)
  config.ts             # env loading, paths, productIdFromUrl (Task 1)
  vault.ts              # AES-256-GCM encrypted secret store (Task 1)
  llm.ts                # Anthropic client factory + LlmClient type (Task 8)
  catalog/schema.ts     # zod schemas + types for Action, Binding, Capture, ReplayRun (Task 2)
  catalog/store.ts      # load/save/merge catalog + captures + replays (Task 2)
  catalog/search.ts     # MiniSearch index over actions (Task 2)
  catalog/redact.ts     # redaction + secret scan (Task 3)
  connect/authProbe.ts  # detect auth methods from a product URL (Task 5)
  connect/session.ts    # headful login → storageState in vault; cookieHeaderFor (Task 6)
  discovery/openapi.ts  # OpenAPI → public actions (Task 4)
  discovery/recorder.ts # Playwright network recorder → RawExchange[] (Task 7)
  discovery/crawler.ts  # read-only BFS crawl + guided record mode (Task 7)
  discovery/normalize.ts# filter, templatize, cluster, inferSchema (Task 7)
  discovery/authRecipe.ts # header recipes for session replay (Task 7)
  discovery/label.ts    # Claude labelling + public matching → private/both actions (Task 8)
  discovery/job.ts      # orchestrator + event bus (Task 10)
  exec/executor.ts      # buildRequest + executeAction (Task 9)
  agent/tools.ts        # meta-tool definitions + handlers (Task 11)
  agent/loop.ts         # manual tool loop, approvals, events (Task 11)
  agent/verify.ts       # isVerifiedBy (Task 11)
  agent/prompt.ts       # system prompt (Task 11)
scripts/
  check-secrets.ts      # CI/pre-commit secret scan over catalog/ (Task 3)
  replay-suite.ts       # fresh-agent replay over the catalog (Task 14)
web/
  index.html, src/main.tsx, src/App.tsx, src/api.ts
  src/pages/Connect.tsx, Catalog.tsx, Chat.tsx (Task 13)
tests/                  # mirrors server/, plus fixtures/ (Tasks 1–12)
catalog/brevo/          # generated, committed: catalog.json, captures/, replays/
README.md, NOTES.md
```

---

### Task 1: Scaffold, config and encrypted vault

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.env.example`, `server/config.ts`, `server/vault.ts`
- Test: `tests/config.test.ts`, `tests/vault.test.ts`

**Interfaces:**
- Produces: `productIdFromUrl(url: string): string`; `paths: { data: string; catalog(product: string): string }`; `class Vault { static open(file: string, key: Buffer): Promise<Vault>; get(ref: string): string | undefined; set(ref: string, value: string): Promise<void>; delete(ref: string): Promise<void>; values(): string[] }`; secret refs are strings like `brevo:apiKey`, `brevo:storageState`, `brevo:sessionHeader:<name>`.

- [ ] **Step 1: Init repo and package.** `git init`; `package.json` `"type":"module"`, scripts `dev` (concurrently `tsx watch server/index.ts` + `vite`), `test` (`vitest run`), `check:secrets`, `replay:suite`, `setup` (writes `APP_SECRET=<32 random bytes hex>` to `.env` if missing, runs `npx playwright install chromium`). `.gitignore`: `node_modules`, `data/`, `.env`, `dist`, `playwright-report`. `.env.example`: `ANTHROPIC_API_KEY=`, `APP_SECRET=`, `MODEL=claude-opus-5-5`, `PORT=5174`.
- [ ] **Step 2: Write failing tests.**

```ts
test("productIdFromUrl", () => {
  expect(productIdFromUrl("https://www.brevo.com")).toBe("brevo");
  expect(productIdFromUrl("brevo.com/pricing")).toBe("brevo");
  expect(productIdFromUrl("https://app.example.co.uk/x")).toBe("example");
});
test("vault round-trips and never stores plaintext", async () => {
  const f = tmpFile(); const v = await Vault.open(f, randomBytes(32));
  await v.set("p:apiKey", "xkeysib-SECRET123");
  expect((await Vault.open(f, keyUsed)).get("p:apiKey")).toBe("xkeysib-SECRET123");
  expect(readFileSync(f, "utf8")).not.toContain("SECRET123");
});
test("vault with wrong key throws", async () => { await expect(Vault.open(f, randomBytes(32))).rejects.toThrow(/decrypt/i); });
```

- [ ] **Step 3: Run `npm test` and confirm it fails** (functions not defined).
- [ ] **Step 4: Implement.** Vault file = JSON `{iv, tag, data}` base64, AES-256-GCM via `node:crypto`, whole map re-encrypted on each `set`. `productIdFromUrl` strips `www.`/`app.` style subdomains by taking the label before the public suffix (handle two-part suffixes `co.uk`, `com.br`, `com.au` with a small list).
- [ ] **Step 5: Run `npm test` and confirm it passes.**
- [ ] **Step 6: Commit** `chore: scaffold project with config and encrypted vault`.

### Task 2: Catalog schema, store and search

**Files:**
- Create: `server/catalog/schema.ts`, `server/catalog/store.ts`, `server/catalog/search.ts`
- Test: `tests/catalog/store.test.ts`, `tests/catalog/search.test.ts`

**Interfaces:**
- Produces (zod schemas exported alongside inferred types):

```ts
type Visibility = "public" | "private" | "both";
type Verb = "read" | "create" | "update" | "delete" | "send" | "other";
type ParamMapping = { name: string; in: "path" | "query" | "body"; pointer: string }; // path var name | query key | JSON pointer
type HeaderRecipe = { name: string; source: { kind: "static"; value: string } | { kind: "cookie"; cookie: string } | { kind: "vault"; ref: string } };
type Binding = {
  kind: "public" | "private"; method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  baseUrl: string; pathTemplate: string; contentType?: "json" | "form";
  auth: { type: "apiKey"; header: string; ref: string } | { type: "session"; ref: string; headers: HeaderRecipe[] };
  inputSchema: JSONSchema7; params: ParamMapping[]; bodyTemplate?: unknown;
  source: { type: "openapi"; operationId: string; docsUrl?: string } | { type: "capture"; captureIds: string[] };
};
type ReplayRef = { runId: string; at: string; ok: boolean; freshAgent: boolean; verified: boolean };
type Action = { id: string; name: string; description: string; resource: string; verb: Verb; tags: string[];
  visibility: Visibility; bindings: Binding[]; replay: { status: "verified" | "failed" | "untested"; runs: ReplayRef[] } };
type Catalog = { product: string; generatedAt: string; actions: Action[] };
type Capture = { id: string; at: string; pageUrl: string; request: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  response: { status: number; contentType: string; bodySample?: unknown } };
type ReplayRun = { runId: string; chatId: string; at: string; actionId: string; binding: "public" | "private"; freshAgent: boolean;
  params: unknown; request: { method: string; url: string; headers: Record<string, string>; body?: unknown };
  response: { status: number; body: unknown }; ok: boolean; verifiedBy?: { runId: string; actionId: string } };
```

  `computeVisibility(bindings: Binding[]): Visibility`; `class CatalogStore { constructor(dir: string); load(): Promise<Catalog>; upsertActions(actions: Action[]): Promise<void>; saveCapture(c: Capture): Promise<void>; getCapture(id): Promise<Capture | undefined>; saveReplay(r: ReplayRun): Promise<void>; recordReplay(actionId: string, ref: ReplayRef): Promise<void> }`; `class CatalogIndex { constructor(actions: Action[]); search(q: string, opts?: { visibility?: Visibility; limit?: number }): Action[]; get(id: string): Action | undefined }`.

- [ ] **Step 1: Write failing tests.**

```ts
test("computeVisibility", () => {
  expect(computeVisibility([pub])).toBe("public");
  expect(computeVisibility([priv])).toBe("private");
  expect(computeVisibility([pub, priv])).toBe("both");
});
test("upsert merges by id, keeps replay history, merges bindings by kind", async () => {
  await store.upsertActions([actionA_publicOnly]);
  await store.recordReplay("contacts.create", { runId: "r1", at, ok: true, freshAgent: true, verified: true });
  await store.upsertActions([actionA_privateOnly, actionA_publicOnly]); // re-discovery
  const c = await store.load();
  expect(c.actions.filter(a => a.id === "contacts.create")).toHaveLength(1);
  expect(c.actions[0].visibility).toBe("both");
  expect(c.actions[0].replay).toMatchObject({ status: "verified", runs: [{ runId: "r1" }] });
});
test("replay status: verified beats ok, failed only if no ok run", ...);
test("search ranks name/description matches and filters visibility", () => {
  const idx = new CatalogIndex(fixtureActions);
  expect(idx.search("add contact to list")[0].id).toBe("contacts.addToList");
  expect(idx.search("campaign", { visibility: "private" }).every(a => a.visibility !== "public")).toBe(true);
});
```

- [ ] **Step 2: Run and confirm FAIL.**
- [ ] **Step 3: Implement.** Store writes `catalog.json` with actions sorted by id (stable diffs); captures/replays one file each. MiniSearch fields `name` (boost 3), `description`, `tags`, `resource`, with fuzzy 0.2 and prefix matching. `replay.status` = `verified` if any run is verified, else `failed` if runs exist and none is ok, else `untested`. A run that is ok but unverified leaves the status `untested`; the UI shows "ran ok" from `runs`.
- [ ] **Step 4: Run and confirm PASS.**
- [ ] **Step 5: Commit** `feat: catalog schema, store with merge, and search index`.

### Task 3: Redaction and secret scan

**Files:**
- Create: `server/catalog/redact.ts`, `scripts/check-secrets.ts`
- Test: `tests/catalog/redact.test.ts`

**Interfaces:**
- Produces: `redactExchange(c: Capture, knownSecrets: string[]): Capture`; `redactValue(v: unknown, knownSecrets: string[]): unknown`; `scanForSecrets(text: string, knownSecrets: string[]): string[]` (returns findings). `check-secrets.ts` scans every file under `catalog/` with the vault's `values()` (if vault is openable) plus generic patterns, and exits 1 on any finding.

- [ ] **Step 1: Write failing tests.**

```ts
test("drops sensitive headers", () => {
  const r = redactExchange(cap({ headers: { cookie: "sid=abc", "x-csrf-token": "t0k", "set-cookie": "a=b", accept: "application/json" } }), []);
  expect(r.request.headers).toEqual({ accept: "application/json", cookie: "[REDACTED]", "x-csrf-token": "[REDACTED]" });
});
test("redacts query tokens and nested body keys", () => {
  const r = redactExchange(cap({ url: "https://app.x.com/api/a?token=zzz&page=2", body: { meta: { csrfToken: "q" }, name: "Spring" } }), []);
  expect(r.request.url).toBe("https://app.x.com/api/a?token=%5BREDACTED%5D&page=2");
  expect(r.request.body).toEqual({ meta: { csrfToken: "[REDACTED]" }, name: "Spring" });
});
test("replaces known vault values anywhere", () => {
  expect(JSON.stringify(redactValue({ deep: ["pre-SECRETVAL-post"] }, ["SECRETVAL"]))).not.toContain("SECRETVAL");
});
test("masks real emails but keeps example.com", () => {
  expect(redactValue({ e: "jane@acme.io", f: "eduardo@example.com" }, [])).toEqual({ e: "user-1@example.com", f: "eduardo@example.com" });
});
test("scan flags brevo-style keys, JWTs and known values", () => {
  expect(scanForSecrets('{"k":"xkeysib-0123456789abcdef0123456789abcdef"}', [])).not.toHaveLength(0);
  expect(scanForSecrets("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig", [])).not.toHaveLength(0);
});
```

- [ ] **Step 2: Run and confirm FAIL.**
- [ ] **Step 3: Implement.** Sensitive header names: `cookie`, `set-cookie`, `authorization`, `api-key`, `x-api-key`, and any name matching `/csrf|xsrf|token|session|auth/i`. Sensitive keys (query + JSON): `/pass(word)?|secret|token|csrf|xsrf|session|api[-_]?key|auth/i`. Generic patterns: `xkeysib-[a-f0-9]{20,}`, `xsmtpsib-…`, JWT `eyJ[\w-]+\.[\w-]+\.[\w-]+`, `sk-ant-[\w-]{20,}`. Emails get a stable mapping to `user-N@example.com` within one call.
- [ ] **Step 4: Run and confirm PASS.**
- [ ] **Step 5: Commit** `feat: redaction and secret scanning for catalog evidence`.

### Task 4: OpenAPI ingest → public actions

**Files:**
- Create: `server/discovery/openapi.ts`, `tests/fixtures/openapi-mini.json` (3 ops: `POST /contacts` createContact, `POST /contacts/lists/{listId}/contacts/add` addContactToList, `GET /contacts/lists` getLists, with `securitySchemes.api-key: {type: apiKey, in: header, name: api-key}`)
- Test: `tests/discovery/openapi.test.ts`

**Interfaces:**
- Consumes: `Action`, `Binding` (Task 2).
- Produces: `findOpenApiSpec(productUrl: string, fetchFn?: typeof fetch): Promise<{ url: string; spec: OpenAPIDoc } | null>`; `openApiToActions(spec: OpenAPIDoc, opts: { product: string; docsBase?: string }): Action[]`; `apiKeySchemes(spec): { header: string; description?: string }[]`.

- [ ] **Step 1: Write failing tests.**

```ts
test("maps operations to public actions", () => {
  const acts = openApiToActions(mini, { product: "brevo" });
  const add = acts.find(a => a.bindings[0].source.type === "openapi" && a.bindings[0].source.operationId === "addContactToList")!;
  expect(add).toMatchObject({ visibility: "public", verb: "create", resource: "contacts" });
  expect(add.bindings[0]).toMatchObject({ method: "POST", baseUrl: "https://api.brevo.com/v3",
    pathTemplate: "/contacts/lists/{listId}/contacts/add", auth: { type: "apiKey", header: "api-key", ref: "brevo:apiKey" } });
  expect(add.bindings[0].inputSchema.required).toEqual(expect.arrayContaining(["listId"]));
  expect(add.bindings[0].params).toContainEqual({ name: "listId", in: "path", pointer: "listId" });
  expect(add.bindings[0].params).toContainEqual({ name: "emails", in: "body", pointer: "/emails" });
});
test("action ids are stable slugs from operationId", () => expect(ids).toContain("contacts.addContactToList"));
test("resolves $ref and allOf in request bodies", ...);
test("findOpenApiSpec tries llms.txt links then common paths", async () => {
  const f = fakeFetch({ "https://developers.brevo.com/llms.txt": "…[OpenAPI](https://developers.brevo.com/openapi.json)…", "https://developers.brevo.com/openapi.json": mini });
  expect((await findOpenApiSpec("https://www.brevo.com", f))?.url).toBe("https://developers.brevo.com/openapi.json");
});
```

- [ ] **Step 2: Run and confirm FAIL.**
- [ ] **Step 3: Implement.** Candidate hosts: `developers.<domain>`, `docs.<domain>`, `api.<domain>`, `<domain>`; per host try `/llms.txt` (extract `openapi*.json|yaml` links), `/openapi.json`, `/openapi.yaml`, `/swagger.json`. Parse YAML with `yaml`. Resolve local `$ref` with a small resolver (cycle-guarded). `baseUrl` from `servers[0].url`. Verb from method + summary (`GET`→read, `DELETE`→delete, `POST` with `/send|send` in path/summary→send, `POST`→create, `PUT/PATCH`→update). Resource = first path segment. Name = `summary` (fallback humanized operationId). Body properties become top-level params with pointer `/<prop>`; a non-object body becomes param `body` with pointer `""`.
- [ ] **Step 4: Run and confirm PASS. Smoke:** `npx tsx -e` script fetches the real Brevo spec and prints the action count (expect ≥ 250).
- [ ] **Step 5: Commit** `feat: ingest OpenAPI spec into public catalog actions`.

### Task 5: Auth probe

**Files:**
- Create: `server/connect/authProbe.ts`, `tests/fixtures/login.html` (form with password field + "Sign in with Google" + "Sign in with Apple" buttons)
- Test: `tests/connect/authProbe.test.ts`

**Interfaces:**
- Consumes: `findOpenApiSpec`, `apiKeySchemes` (Task 4).
- Produces:

```ts
type AuthMethod =
  | { kind: "apiKey"; header: string; guidance: string; docsUrl?: string }
  | { kind: "oauth2"; guidance: string }
  | { kind: "webSession"; loginUrl: string; appOrigin?: string; options: ("password" | "google" | "apple" | "microsoft" | "sso" | "magicLink")[]; guidance: string };
function probeAuth(productUrl: string, deps?: { fetch?: typeof fetch; renderLogin?: (url: string) => Promise<{ html: string; finalUrl: string }> }): Promise<{ product: string; methods: AuthMethod[] }>;
type LoginOption = "password" | "google" | "apple" | "microsoft" | "sso" | "magicLink";
function parseLoginOptions(html: string): LoginOption[];
```

- [ ] **Step 1: Write failing tests.**

```ts
test("parses login options", () => expect(parseLoginOptions(loginHtml)).toEqual(["password", "google", "apple"]));
test("probe returns apiKey + webSession for a product with a spec and login page", async () => {
  const r = await probeAuth("https://www.brevo.com", { fetch: fakeFetchWithSpecAndHome, renderLogin: async () => ({ html: loginHtml, finalUrl: "https://login.brevo.com/" }) });
  expect(r.methods.map(m => m.kind)).toEqual(["apiKey", "webSession"]);
  expect(r.methods[0]).toMatchObject({ header: "api-key" });
});
test("no spec → only webSession, no throw", ...);
```

- [ ] **Step 2: Run and confirm FAIL.**
- [ ] **Step 3: Implement.** Login URL: first homepage link whose href/text matches `/log ?in|sign ?in/i`, else `https://app.<domain>/`. `renderLogin` default uses Playwright headless (`page.goto`, wait `domcontentloaded`, return `page.content()` + `page.url()`). Guidance for apiKey: the securityScheme `description` if present, else "Create an API key in your account's developer/API settings and paste it below. It is stored encrypted on this machine and never shown again." Guidance for webSession: "Click Connect: a browser window opens, sign in yourself (2FA/captcha are fine), then click 'I'm signed in'." OAuth2 is listed when the spec declares it, with guidance that the app uses the API key path instead (out of scope).
- [ ] **Step 4: Run and confirm PASS.**
- [ ] **Step 5: Commit** `feat: probe product auth methods from URL`.

### Task 6: Browser session connect

**Files:**
- Create: `server/connect/session.ts`
- Test: `tests/connect/session.test.ts`

**Interfaces:**
- Consumes: `Vault` (Task 1).
- Produces: `startLogin(product: string, loginUrl: string): Promise<{ loginId: string }>` (opens headful Chromium, keeps it open); `finishLogin(loginId: string, vault: Vault): Promise<{ appOrigin: string; cookieCount: number }>` (saves `context.storageState()` JSON to vault ref `<product>:storageState`, records the current page origin as `appOrigin` in ref `<product>:appOrigin`, closes the browser); `cookieHeaderFor(storageState: StorageState, url: string): string`; `sessionStatus(product, vault): { connected: boolean; appOrigin?: string }`.

- [ ] **Step 1: Write failing tests** for `cookieHeaderFor` (pure):

```ts
test("matches domain, path, secure and expiry", () => {
  const ss = { cookies: [c("sid","1",".brevo.com","/"), c("x","2","app.brevo.com","/api"), c("old","3",".brevo.com","/", { expires: 1 }), c("other","4","evil.com","/")], origins: [] };
  expect(cookieHeaderFor(ss, "https://app.brevo.com/api/lists")).toBe("sid=1; x=2");
  expect(cookieHeaderFor(ss, "https://app.brevo.com/home")).toBe("sid=1");
});
```

- [ ] **Step 2: Run and confirm FAIL.**
- [ ] **Step 3: Implement.** Domain match: cookie domain with leading dot matches host or subdomains; without dot matches exactly. Skip `expires > 0 && expires < now`. `startLogin` holds `{browser, context, page}` in a module map keyed by `loginId` (uuid). Manual check: run a tiny script that calls `startLogin("brevo", "https://login.brevo.com")`, sign in, call `finishLogin`, confirm `sessionStatus` is connected and `data/vault.enc` contains no readable cookie text.
- [ ] **Step 4: Run and confirm PASS.**
- [ ] **Step 5: Commit** `feat: headful browser login stores session in vault`.

### Task 7: Capture, crawl, normalize, auth recipes

**Files:**
- Create: `server/discovery/recorder.ts`, `server/discovery/crawler.ts`, `server/discovery/normalize.ts`, `server/discovery/authRecipe.ts`, `tests/fixtures/exchanges.json` (≈15 raw exchanges: 3× `GET /api/lists/123`, `GET /api/lists/987`, 2× `POST /api/segments` with different bodies, a `GET` to `google-analytics.com`, a `.js` asset, a `text/html` doc, a `POST` with header `x-csrf-token` equal to cookie `XSRF-TOKEN`, one with header `x-app-token` not in cookies)
- Test: `tests/discovery/normalize.test.ts`, `tests/discovery/authRecipe.test.ts`, `tests/discovery/crawler.test.ts`

**Interfaces:**
- Consumes: `Capture` (Task 2), `cookieHeaderFor`/`StorageState` (Task 6).
- Produces:

```ts
type RawExchange = { at: string; pageUrl: string; method: string; url: string; requestHeaders: Record<string, string>; requestBody?: string;
  status: number; responseHeaders: Record<string, string>; responseBody?: string; resourceType: string };
function attachRecorder(page: Page, sink: (e: RawExchange) => void): () => void;
function crawl(opts: { startUrl: string; storageState: StorageState; maxPages: number; headless: boolean; onPage: (url: string, n: number) => void; onExchange: (e: RawExchange) => void; signal?: AbortSignal }): Promise<void>;
function startGuidedRecording(opts: { startUrl: string; storageState: StorageState; onExchange: (e: RawExchange) => void }): Promise<{ stop: () => Promise<StorageState> }>;
function isApiExchange(e: RawExchange, appOrigin: string): boolean;
function templatizePath(path: string): string;            // "/api/lists/123/contacts" → "/api/lists/{id}/contacts"
type Cluster = { key: string; method: string; origin: string; pathTemplate: string; queryKeys: string[]; samples: RawExchange[]; bodySchema?: JSONSchema7; responseSchema?: JSONSchema7 };
function clusterExchanges(es: RawExchange[], appOrigin: string): Cluster[];
function inferSchema(values: unknown[]): JSONSchema7;
function headerRecipes(samples: RawExchange[], storageState: StorageState, product: string): { recipes: HeaderRecipe[]; vaultValues: Record<string, string> };
```

- [ ] **Step 1: Write failing tests.**

```ts
test("keeps only first-party xhr/fetch JSON-ish exchanges", () => {
  const kept = fixture.filter(e => isApiExchange(e, "https://app.brevo.com"));
  expect(kept.map(e => new URL(e.url).hostname)).not.toContain("www.google-analytics.com");
  expect(kept.some(e => e.url.endsWith(".js"))).toBe(false);
});
test("templatizePath", () => {
  expect(templatizePath("/api/lists/123/contacts")).toBe("/api/lists/{id}/contacts");
  expect(templatizePath("/v2/c/6f1c2a9e-0b5c-4f43-9c2b-1d2e3f4a5b6c")).toBe("/v2/c/{id}");
  expect(templatizePath("/api/a1b2c3d4e5f6a7b8c9d0")).toBe("/api/{id}");
  expect(templatizePath("/api/campaigns/email")).toBe("/api/campaigns/email");
});
test("clusters by method+origin+template and merges body schema", () => {
  const cs = clusterExchanges(fixture, "https://app.brevo.com");
  const seg = cs.find(c => c.key === "POST https://app.brevo.com/api/segments")!;
  expect(seg.samples).toHaveLength(2);
  expect(seg.bodySchema).toMatchObject({ type: "object", properties: { name: { type: "string" } } });
  expect(cs.find(c => c.pathTemplate === "/api/lists/{id}")!.samples).toHaveLength(4);
});
test("inferSchema merges optional fields and arrays", () => {
  expect(inferSchema([{ a: 1, b: ["x"] }, { a: 2 }])).toEqual({ type: "object", properties: { a: { type: "integer" }, b: { type: "array", items: { type: "string" } } }, required: ["a"] });
});
test("header recipes: cookie-mirrored, vaulted, static; drops browser-managed", () => {
  const { recipes, vaultValues } = headerRecipes(samplesWithTokens, storageState, "brevo");
  expect(recipes).toContainEqual({ name: "x-csrf-token", source: { kind: "cookie", cookie: "XSRF-TOKEN" } });
  expect(recipes).toContainEqual({ name: "x-app-token", source: { kind: "vault", ref: "brevo:sessionHeader:x-app-token" } });
  expect(recipes).toContainEqual({ name: "accept", source: { kind: "static", value: "application/json" } });
  expect(recipes.map(r => r.name)).not.toEqual(expect.arrayContaining(["cookie", "user-agent", "sec-ch-ua", "content-length", "host"]));
  expect(Object.keys(vaultValues)).toEqual(["brevo:sessionHeader:x-app-token"]);
});
test("crawler visits same-origin links, skips logout, and records xhr", async () => {
  // tests/fixtures/site/: local static server (node:http) with /, /lists, /logout, and a fetch('/api/lists') on /lists
  const pages: string[] = []; const ex: RawExchange[] = [];
  await crawl({ startUrl: base + "/", storageState: { cookies: [], origins: [] }, maxPages: 10, headless: true, onPage: u => pages.push(u), onExchange: e => ex.push(e) });
  expect(pages.some(p => p.endsWith("/logout"))).toBe(false);
  expect(ex.some(e => e.url.endsWith("/api/lists"))).toBe(true);
}, 60_000);
```

- [ ] **Step 2: Run and confirm FAIL.**
- [ ] **Step 3: Implement.** `isApiExchange`: `resourceType` in `xhr|fetch`, same registrable domain as `appOrigin`, response content-type not `text/html|javascript|css|image|font`, status ≠ 0. ID segment rule: all digits, UUID, ≥16 hex/base62 chars containing a digit, or a value seen as an `id` field in an earlier response body (skip that last one if it bloats). Crawler: BFS over `a[href]` + elements with `href`-like `data-*`/router links, same origin as `startUrl`, deny `/logout|log-out|signout|sign-out|delete|remove|unsubscribe|billing\/cancel/i`, per page `waitForLoadState("networkidle", { timeout: 8000 })` swallowed, max `maxPages`. Header recipe rules: drop `cookie`, `host`, `content-length`, `user-agent`, `sec-*`, `accept-encoding`, `connection`, `origin`, `referer` (re-add `origin`/`referer` statically as the app origin); header value equal to a cookie value → `cookie` recipe; name matches `/token|csrf|xsrf|auth|session/i` or value looks high-entropy (≥20 chars, mixed classes) → `vault` recipe with the latest value; else `static`.
- [ ] **Step 4: Run and confirm PASS.**
- [ ] **Step 5: Commit** `feat: capture, crawl and normalize private web traffic`.

### Task 8: Claude labelling and public matching

**Files:**
- Create: `server/llm.ts`, `server/discovery/label.ts`
- Test: `tests/discovery/label.test.ts`

**Interfaces:**
- Consumes: `Cluster` (Task 7), `Action`/`Binding`/`Capture` (Task 2), `CatalogIndex` (Task 2), `redactExchange` (Task 3), `HeaderRecipe` (Task 7).
- Produces: `createClient(): Anthropic`; `type LlmClient = { beta: { messages: { create: Anthropic["beta"]["messages"]["create"] } }; messages: { parse: Anthropic["messages"]["parse"] } }`;

```ts
const LabelSchema = z.object({
  isBusinessAction: z.boolean(), id: z.string(), name: z.string(), description: z.string(),
  resource: z.string(), verb: z.enum(["read","create","update","delete","send","other"]),
  sameAsOperationId: z.string().nullable(),
  params: z.array(z.object({ name: z.string(), in: z.enum(["path","query","body"]), pointer: z.string(), description: z.string(), required: z.boolean() })),
});
function labelCluster(c: Cluster, candidates: Action[], client: LlmClient): Promise<z.infer<typeof LabelSchema> | null>;
function clusterToAction(c: Cluster, label: Label, ctx: { product: string; captureIds: string[]; recipes: HeaderRecipe[]; publicMatch?: Action }): Action;
```

- [ ] **Step 1: Write failing tests** (fake `LlmClient` whose `messages.parse` returns a canned `parsed_output`):

```ts
test("private-only cluster becomes a private action with capture refs and body template", () => {
  const a = clusterToAction(segCluster, segLabel, { product: "brevo", captureIds: ["cap1","cap2"], recipes });
  expect(a).toMatchObject({ visibility: "private", verb: "create", id: "segments.create" });
  expect(a.bindings[0]).toMatchObject({ kind: "private", method: "POST", baseUrl: "https://app.brevo.com", pathTemplate: "/api/segments",
    auth: { type: "session", ref: "brevo:storageState", headers: recipes }, source: { type: "capture", captureIds: ["cap1","cap2"] } });
  expect(a.bindings[0].params).toContainEqual({ name: "name", in: "body", pointer: "/name" });
  expect(a.bindings[0].bodyTemplate).toMatchObject({ name: "<name>" }); // param leaves replaced with "<param>" placeholders, constants kept
});
test("matched cluster merges into the public action as 'both' with public id", () => {
  const a = clusterToAction(listCluster, { ...listLabel, sameAsOperationId: "getLists" }, { ...ctx, publicMatch: getListsAction });
  expect(a.id).toBe(getListsAction.id); expect(a.visibility).toBe("both"); expect(a.bindings.map(b => b.kind)).toEqual(["public","private"]);
});
test("labelCluster sends redacted samples and top-5 public candidates, returns null for non-business", async () => {
  const client = fakeParse({ isBusinessAction: false, ... });
  expect(await labelCluster(telemetryCluster, [], client)).toBeNull();
  expect(JSON.stringify(client.calls[0])).not.toContain("sid=");
});
test("refusal or parse failure returns null and does not throw", ...);
```

- [ ] **Step 2: Run and confirm FAIL.**
- [ ] **Step 3: Implement.** `labelCluster` calls `client.messages.parse({ model, max_tokens: 4000, output_config: { effort: "low", format: zodOutputFormat(LabelSchema) }, messages })`, with a prompt carrying: method + template, query keys, up to 2 redacted request/response samples (bodies truncated to 2 KB), the page URLs they came from, and up to 5 candidates from `CatalogIndex.search(pathWords + pageWords, { visibility: "public" })` as `{id, operationId, method, path, summary}`. Instruct: business-action naming in "Verb a noun" form, `sameAsOperationId` only when it is the same business effect on the same resource, never for a merely similar one. Run clusters with concurrency 4. `clusterToAction`: private binding `inputSchema` built from label params + cluster schemas.
- [ ] **Step 4: Run and confirm PASS.**
- [ ] **Step 5: Commit** `feat: label captured endpoints into private/both actions with Claude`.

### Task 9: Executor

**Files:**
- Create: `server/exec/executor.ts`
- Test: `tests/exec/executor.test.ts`

**Interfaces:**
- Consumes: `Action`, `Binding` (Task 2), `Vault` (Task 1), `cookieHeaderFor` (Task 6), `redactValue` (Task 3).
- Produces:

```ts
type ExecError = { code: "VALIDATION" | "SESSION_EXPIRED" | "AUTH" | "HTTP" | "NETWORK" | "NOT_CONNECTED"; message: string; details?: unknown };
type ExecResult = { ok: boolean; status: number; binding: "public" | "private"; request: ReplayRun["request"]; body: unknown; truncated: boolean; error?: ExecError };
function pickBinding(a: Action, prefer?: "public" | "private"): Binding;    // default: public if present (stable docs), else private
function buildRequest(b: Binding, params: Record<string, unknown>, creds: { apiKey?: string; storageState?: StorageState; vault: Vault }): { url: string; init: RequestInit };
function executeAction(a: Action, params: Record<string, unknown>, deps: { vault: Vault; product: string; prefer?: "public" | "private"; fetch?: typeof fetch; loginHosts?: string[] }): Promise<ExecResult>;
```

- [ ] **Step 1: Write failing tests** (`fetch` is a vi.fn capturing calls).

```ts
test("public: path/query/body params and api-key header", () => {
  const { url, init } = buildRequest(addToListPublic, { listId: 7, emails: ["eduardo@example.com"] }, { apiKey: "K", vault });
  expect(url).toBe("https://api.brevo.com/v3/contacts/lists/7/contacts/add");
  expect(new Headers(init.headers).get("api-key")).toBe("K");
  expect(JSON.parse(init.body as string)).toEqual({ emails: ["eduardo@example.com"] });
});
test("private: bodyTemplate filled, cookies + recipes applied", () => {
  const { init } = buildRequest(segPrivate, { name: "VIP" }, { storageState, vault });
  const h = new Headers(init.headers);
  expect(h.get("cookie")).toContain("XSRF-TOKEN=abc"); expect(h.get("x-csrf-token")).toBe("abc"); expect(h.get("x-app-token")).toBe("vaulted");
  expect(JSON.parse(init.body as string)).toEqual({ name: "VIP", type: "dynamic" });
});
test("VALIDATION: missing required param → no fetch", async () => {
  const r = await executeAction(addToList, { emails: ["e@example.com"] }, deps);
  expect(r.error).toMatchObject({ code: "VALIDATION" }); expect(r.error!.message).toMatch(/listId/); expect(fetchMock).not.toHaveBeenCalled();
});
test("SESSION_EXPIRED: 200 text/html or redirect to login host", async () => {
  fetchMock.mockResolvedValue(new Response("<html>Log in</html>", { status: 200, headers: { "content-type": "text/html" } }));
  expect((await executeAction(segAction, { name: "x" }, { ...deps, prefer: "private" })).error?.code).toBe("SESSION_EXPIRED");
});
test("AUTH: 401 on api key surfaces server message + guidance", async () => {
  fetchMock.mockResolvedValue(Response.json({ code: "unauthorized", message: "unrecognised IP address 1.2.3.4" }, { status: 401 }));
  const r = await executeAction(addToList, okParams, deps);
  expect(r.error).toMatchObject({ code: "AUTH" }); expect(r.error!.message).toMatch(/unrecognised IP address/); expect(r.error!.message).toMatch(/authori[sz]ed IPs|API key/i);
});
test("NOT_CONNECTED when vault lacks the credential", ...);
test("large body truncated to 20000 chars with truncated:true", ...);
test("request in result is redacted (no api-key, no cookie values)", ...);
```

- [ ] **Step 2: Run and confirm FAIL.**
- [ ] **Step 3: Implement.** Validate with Ajv (`allErrors: true`, `coerceTypes: true`) against `binding.inputSchema`; message lists `instancePath`/`missingProperty`. Path vars are `encodeURIComponent`'d. JSON bodies: deep-clone `bodyTemplate` (or `{}`), set each body param at its pointer (create intermediates), and drop unfilled optional `"<param>"` placeholders. `fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30_000) })`. Session-expired rule: private binding and (status 401/403, or 3xx `location` on a host in `loginHosts`/matching `/login|signin/`, or 2xx `text/html` when the capture's response was JSON). AUTH rule: public binding with 401/403.
- [ ] **Step 4: Run and confirm PASS.**
- [ ] **Step 5: Commit** `feat: execute public and private bindings over HTTP`.

### Task 10: Discovery job orchestrator

**Files:**
- Create: `server/discovery/job.ts`
- Test: `tests/discovery/job.test.ts`

**Interfaces:**
- Consumes: Tasks 2–8 producers.
- Produces:

```ts
type DiscoveryEvent =
  | { type: "phase"; phase: "public" | "crawl" | "record" | "normalize" | "label" | "save" }
  | { type: "progress"; phase: string; done: number; total?: number; message: string }
  | { type: "action"; id: string; name: string; visibility: Visibility }
  | { type: "log"; level: "info" | "warn"; message: string }
  | { type: "done"; counts: { public: number; private: number; both: number; captures: number } }
  | { type: "error"; message: string };
class DiscoveryJob { id: string; events: DiscoveryEvent[]; subscribe(fn: (e: DiscoveryEvent) => void): () => void; cancel(): void }
function startDiscovery(opts: { product: string; productUrl: string; mode: "full" | "publicOnly"; maxPages?: number }, deps: { vault: Vault; store: CatalogStore; client: LlmClient; crawlFn?: typeof crawl }): DiscoveryJob;
function startRecording(product: string, deps): Promise<{ job: DiscoveryJob; stop: () => Promise<void> }>; // guided mode: stop() runs normalize → label → save on what was recorded
```

- [ ] **Step 1: Write failing test** with stubbed crawl (emits fixture exchanges), fake LLM, temp store:

```ts
test("full run emits phases in order and saves public+private actions and redacted captures", async () => {
  const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "full" }, deps);
  await done(job);
  expect(job.events.filter(e => e.type === "phase").map(e => (e as any).phase)).toEqual(["public","crawl","normalize","label","save"]);
  const c = await deps.store.load();
  expect(c.actions.some(a => a.visibility === "private")).toBe(true);
  expect(await readAllCaptures()).not.toContain("XSRF-TOKEN=abc");
  expect(job.events.at(-1)).toMatchObject({ type: "done" });
});
test("vault receives header-recipe values; catalog never does", ...);
test("cancel stops crawl and emits error 'cancelled'", ...);
```

- [ ] **Step 2: Run and confirm FAIL.**
- [ ] **Step 3: Implement.** Public phase: `findOpenApiSpec` → `openApiToActions` → `upsertActions`. Crawl phase requires a connected session (else log warn and skip private phases). Save phase: `redactExchange(capture, vault.values())` before `saveCapture`; header-recipe `vaultValues` go to `vault.set`. Raw exchanges are kept in memory only.
- [ ] **Step 4: Run and confirm PASS.**
- [ ] **Step 5: Commit** `feat: discovery job orchestration with progress events`.

### Task 11: Agent tools, loop and verification

**Files:**
- Create: `server/agent/tools.ts`, `server/agent/loop.ts`, `server/agent/verify.ts`, `server/agent/prompt.ts`
- Test: `tests/agent/verify.test.ts`, `tests/agent/loop.test.ts`

**Interfaces:**
- Consumes: `CatalogIndex`, `CatalogStore`, `ReplayRun` (Task 2), `executeAction`, `ExecResult` (Task 9), `LlmClient` (Task 8).
- Produces:

```ts
const TOOLS: Anthropic.Beta.Messages.BetaTool[]; // search_catalog{query:string, visibility?:"public"|"private"|"both"}, describe_action{action_id:string}, execute_action{action_id:string, params:object, binding?:"public"|"private"}; strict where schema allows
type ChatState = { id: string; createdAt: string; messages: Anthropic.Beta.Messages.BetaMessageParam[]; runs: ReplayRun[] };
type AgentEvent =
  | { type: "text"; text: string } | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; result: unknown; isError: boolean; runId?: string }
  | { type: "approval_required"; id: string; actionId: string; name: string; params: unknown }
  | { type: "verified"; writeRunId: string; readRunId: string } | { type: "done" } | { type: "error"; message: string };
function isVerifiedBy(writeParams: unknown, readBody: unknown): boolean;
function runAgentTurn(chat: ChatState, userText: string, deps: { client: LlmClient; index: CatalogIndex; store: CatalogStore; exec: (a: Action, p: Record<string, unknown>, prefer?: "public" | "private") => Promise<ExecResult>; approve: (req: { id: string; action: Action; params: unknown }) => Promise<boolean>; emit: (e: AgentEvent) => void }): Promise<void>;
```

- [ ] **Step 1: Write failing tests.**

```ts
test("isVerifiedBy finds distinctive string params in read body", () => {
  expect(isVerifiedBy({ email: "eduardo@example.com", listIds: [2] }, { contacts: [{ email: "eduardo@example.com" }] })).toBe(true);
  expect(isVerifiedBy({ name: "VIP" }, { items: [] })).toBe(false);
  expect(isVerifiedBy({ a: "ok" }, { x: "ok" })).toBe(false); // < 4 chars ignored
});
test("loop: search → execute → read → verified event and replay saved", async () => {
  const client = scriptedClient([
    toolUse("search_catalog", { query: "create contact" }),
    toolUse("execute_action", { action_id: "contacts.createContact", params: { email: "eduardo@example.com" } }),
    toolUse("execute_action", { action_id: "contacts.getContactInfo", params: { identifier: "eduardo@example.com" } }),
    endTurn("Done — Eduardo was created and verified."),
  ]);
  await runAgentTurn(chat, "Create a contact for Eduardo", { ...deps, client });
  expect(events.map(e => e.type)).toEqual(expect.arrayContaining(["tool_call","tool_result","verified","text","done"]));
  expect(savedReplays).toHaveLength(2); expect(savedReplays[0]).toMatchObject({ freshAgent: true, ok: true, verifiedBy: { actionId: "contacts.getContactInfo" } });
});
test("delete actions require approval; denial returns is_error tool_result and no exec", ...);
test("unknown action_id → is_error result naming search_catalog", ...);
test("all tool_results of one assistant turn go back in a single user message", ...);
test("refusal stop_reason emits error and stops", ...);
test("request uses fallbacks:'default', effort medium, no forced tool_choice", () => expect(client.calls[0]).toMatchObject({ fallbacks: "default", betas: ["server-side-fallback-2026-07-01"], output_config: { effort: "medium" } }));
```

- [ ] **Step 2: Run and confirm FAIL.**
- [ ] **Step 3: Implement.** Manual loop per the claude-api TS manual-loop pattern on `client.beta.messages.create`: push full `response.content` as the assistant turn; handle `pause_turn` (re-send), `refusal` (emit error), `end_turn` (emit text, done); cap 25 iterations. `describe_action` returns bindings' `inputSchema`, params and, for private bindings, the capture ids (not capture bodies). Approval is required for verb `delete` and `send`. Every `execute_action` creates a `ReplayRun` (`freshAgent: true` since every chat starts with only the system prompt + tools), saved via `store.saveReplay` and `store.recordReplay`; after a successful read, check earlier successful writes in `chat.runs` with `isVerifiedBy` → set `verifiedBy`, re-save, emit `verified`. System prompt (`prompt.ts`): product name, the three tools, "search before acting; look up ids (e.g. list ids by name) with read actions instead of guessing; after any write, verify with a read action; prefer public bindings unless the action is private-only or the user asks; never invent params". Use top-level `cache_control: { type: "ephemeral" }`.
- [ ] **Step 4: Run and confirm PASS.**
- [ ] **Step 5: Commit** `feat: catalog-driven chat agent with replay evidence and verification`.

### Task 12: HTTP API

**Files:**
- Create: `server/index.ts`
- Test: `tests/api.test.ts` (uses `app.request(...)` with stubbed deps)

**Interfaces:**
- Consumes: everything above.
- Produces (all JSON unless SSE; `createApp(deps)` exported for tests):
  - `POST /api/probe {url}` → `{product, methods: AuthMethod[]}`
  - `POST /api/connect/apikey {product, apiKey}` → `{ok}` (validates with the first public `read` action that has no required params; public actions already exist because `/api/probe` also runs a `publicOnly` discovery, which needs no LLM. Stores the key in the vault and never echoes it)
  - `POST /api/connect/login/start {product, loginUrl}` → `{loginId}`; `POST /api/connect/login/finish {loginId}` → `{appOrigin, cookieCount}`
  - `GET /api/status/:product` → `{apiKey: boolean, session: {connected, appOrigin?}, anthropic: boolean}`
  - `POST /api/discovery {product, productUrl, mode}` → `{jobId}`; `GET /api/discovery/:jobId/events` → SSE (replays past events then live)
  - `POST /api/record/start {product}` → `{jobId}`; `POST /api/record/stop {jobId}` → `{ok}`
  - `GET /api/catalog/:product` → `Catalog`; `GET /api/captures/:product/:id` → `Capture`; `GET /api/replays/:product/:runId` → `ReplayRun`
  - `POST /api/chats {product}` → `{chatId}`; `POST /api/chats/:id/messages {text}` → SSE of `AgentEvent`; `POST /api/chats/:id/approvals/:toolId {approve: boolean}` → `{ok}`
  - Serves `web/dist` in production; binds `127.0.0.1` only.

- [ ] **Step 1: Write failing tests:** `POST /api/connect/apikey` stores the key and the response body does not contain it; `GET /api/status` never contains vault values; discovery SSE stream begins with already-emitted events; server listens on 127.0.0.1 (assert config).
- [ ] **Step 2: Run and confirm FAIL.**
- [ ] **Step 3: Implement** with Hono + `streamSSE` from `hono/streaming`; chats held in memory map; approvals resolve pending promises keyed by tool id.
- [ ] **Step 4: Run and confirm PASS.**
- [ ] **Step 5: Commit** `feat: REST + SSE API for connect, discovery, catalog and chat`.

### Task 13: Web UI

**Files:**
- Create: `vite.config.ts` (proxy `/api` → server port), `web/index.html`, `web/src/main.tsx`, `web/src/App.tsx`, `web/src/api.ts`, `web/src/pages/Connect.tsx`, `web/src/pages/Catalog.tsx`, `web/src/pages/Chat.tsx`

**Interfaces:**
- Consumes: Task 12 endpoints and the `AgentEvent`/`DiscoveryEvent`/`Catalog` types (import types from `server/` via a `shared` tsconfig path).

Pages:
```
Connect:  [ https://www.brevo.com      ] [Detect]
          Found: ● API key (header api-key) — where to get it … [•••••••] [Save]  ✓ saved
                 ● Web session (password, Google, Apple) [Open login window] → [I'm signed in]  ✓ connected app.brevo.com
          Anthropic: ✓ configured (from .env / ant auth login)
Catalog:  [Run discovery] [Record a flow ▸ / ■ Stop]   phase: label 34/51 ▓▓▓▓▓░░  live log ▾
          filters: visibility [all|public|private|both]  replay [all|verified|untested|failed]  search [   ]
          table: name | resource | verb | visibility badge | replay badge   → drawer: bindings, input schema, capture(s), replay runs
Chat:     [New chat (fresh agent)]  transcript with tool-call cards (request ▸ / response ▸), "verified ✓ by <read action>" chips,
          approval prompt card for delete/send; sample prompt chips incl. the brief's Eduardo prompt
```

- [ ] **Step 1: Implement the three pages** with plain CSS; SSE via `EventSource` for discovery, `fetch` + ReadableStream reader for chat SSE (POST).
- [ ] **Step 2: Verify `npm run build` succeeds and `tsc --noEmit` passes.**
- [ ] **Step 3: Manual check in a browser** (`npm run dev`): Connect detects methods for `https://www.brevo.com`; the API key field clears after save; Catalog renders fixture catalog with filters; Chat streams a reply.
- [ ] **Step 4: Commit** `feat: web interface for connect, catalog and chat`.

### Task 14: Replay suite, live run on Brevo, evidence and docs

**Files:**
- Create: `scripts/replay-suite.ts`, `README.md`, `NOTES.md`
- Generated + committed: `catalog/brevo/catalog.json`, `catalog/brevo/captures/*.json`, `catalog/brevo/replays/*.json`, `catalog/brevo/REPLAY_REPORT.md`

**Interfaces:**
- Consumes: `runAgentTurn`, `CatalogStore`, `executeAction`.
- Produces: `npm run replay:suite -- --product brevo [--visibility private] [--limit 40] [--writes]`: for each selected action, a **new** `ChatState` and a prompt generated from the action (`"Using the catalog, <name>. Use test data prefixed 'mc-test-'; then verify."`), auto-approve off (skips delete/send unless `--writes`), records pass/fail, then writes `REPLAY_REPORT.md` (table: action, visibility, binding used, ok, verified, runId link, capture link).

- [ ] **Step 1: Implement the suite** (reads by default; `--writes` includes create/update on `mc-test-` data).
- [ ] **Step 2: Live run (needs the user's free Brevo account, the API key and a signed-in session):** Connect → discovery full → guided recording of at least: create a list, create a segment or folder, duplicate/rename an email campaign draft, any settings change not in the public spec. Confirm the catalog shows private and both actions, each with a capture.
- [ ] **Step 3: Fresh-agent private proof:** new chat → ask for one private-only action → confirm via a read action in the chat (verified chip) **and** independently in the Brevo UI by the user. Record the runId in `NOTES.md`.
- [ ] **Step 4: Run the brief's prompt** ("Create a contact for Eduardo (eduardo@example.com) and add him to the Newsletter list.") in a fresh chat; expect a list lookup by name, then create + add-to-list, then a verified chip. If no list named Newsletter exists, the agent says so and asks before creating it.
- [ ] **Step 5: Run `npm run replay:suite -- --product brevo --writes --limit 60`**, then `npm run check:secrets` → exit 0.
- [ ] **Step 6: Write `README.md`:** prerequisites, `npm install && npm run setup`, Anthropic credentials (`ant auth login` or `ANTHROPIC_API_KEY` in `.env`), where to create the Brevo API key and that it's entered on the Connect page (stored encrypted in `data/`, gitignored), Brevo authorised-IP note, `npm run dev`, walkthrough of the three pages, the catalog format, how verification works, test commands, known gaps (autonomous write explorer, JS-bundle endpoint mining for uncaptured endpoints, OAuth flow, multi-account, session refresh).
- [ ] **Step 7: Write `NOTES.md`:** facts only (what was built per task, models/tools used, test results, live-run results and runIds, what failed and how it was fixed) for the user to write the email themselves.
- [ ] **Step 8: Run full `npm test` and confirm it passes; commit** `docs: replay evidence, README and notes`.
