# Live Proof, Claude Explorer, Clean Evidence and Docker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove the existing app live on Brevo. Add a Claude explorer that discovers private actions by itself under
code-enforced safety rules. Keep the user's data out of committed evidence. Ship a one-command Docker setup with an
in-app browser view and an AWS (Bedrock) option.

**Architecture:**
- The explorer is a new `server/explore/` module. It has a pure safety guard, a Playwright browser wrapper (numbered
  snapshot, click, fill, goto, plus a request-level route guard), and an agent built on the Anthropic SDK tool
  runner.
- Its traffic goes through the existing `processExchanges` pipeline as a new `explore` phase of a `DiscoveryJob`.
- Docker runs the production build (`npm start`) beside Xvfb + x11vnc + noVNC, so headful browsers appear in an
  iframe on the Connect and Catalog pages.

**Tech Stack:**
- Node 24, TypeScript ESM, Hono, Playwright, `@anthropic-ai/sdk` (tool runner, `betaZodTool`), `@anthropic-ai/bedrock-sdk`
- zod 4, Vitest, React + Vite
- Docker (Xvfb, x11vnc, noVNC/websockify)

**Spec:** `docs/superpowers/specs/2026-12-17-explorer-docker-design.md`. Base design:
`docs/superpowers/specs/2026-12-17-brevo-agent-catalog-design.md`.

## Global Constraints

- No password, API key, cookie, CSRF/session token, `storageState` or `TEST_EMAIL` value is ever written outside
  `data/` or `.env` (both gitignored). `npm run check:secrets` must pass before every commit that touches `catalog/`.
- No `brevo` string literal under `server/`, except in tests and fixtures.
- Test data prefix is exactly `mc-test-`. The explorer's only allowed send target is `process.env.TEST_EMAIL`.
- Model: `MODEL()` from `server/config.ts` (default `claude-opus-5-5`). On provider `anthropic`, requests add
  `betas: ["server-side-fallback-2026-07-01"], fallbacks: "default"`. On provider `bedrock`, neither is sent. Never
  send `thinking: {type:"disabled"}`, `budget_tokens`, `temperature` or a forced `tool_choice`.
- The private execution path (chat, replay suite) stays plain HTTP. Playwright is used only for Connect, crawl,
  record and explore.
- Published Docker ports bind `127.0.0.1` only. The API keeps its local-only Host/Origin checks.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Run `graphify update .` after code changes only if `graphify-out/` exists (it does not today).

## Review Focus

1. **Destructive GET:** a link such as `GET /api/contacts/unsubscribe?id=7` on a real contact must be blocked like a
   DELETE, not let through because it is a GET. Test in Task 3.
2. **Session expires mid-exploration:** the app redirects to the login host. The explorer must stop with "session
   expired, reconnect on the Connect page" instead of filling the login form. Test in Task 5.
3. **New tabs and confirm modals:** a click that opens a new tab (`target=_blank`) or an in-page modal. The next
   snapshot must show the newest page or the modal's buttons. Test in Task 4.
4. **Shaping must not break verification:** replays are stored as shapes, but `verifiedBy` and `evidence` must still
   be set from the in-memory full body. Test in Task 2.
5. **Docker writes as root:** `data/` and `catalog/` written by the container must stay writable by the host user,
   so `npm run dev` still works afterwards. Checked in Task 7 (compose runs as `${UID:-1000}:${GID:-1000}`).

---

### Task 1: Live proof on the user's Brevo account (checkpoint 1, manual, user present)

**Files:**
- Modify: `NOTES.md` ("Not yet done" checklist, plus a new "Live run" section)
- Generated: `catalog/brevo/captures/*.json`, `catalog/brevo/replays/*.json`, `catalog/brevo/catalog.json`

**Interfaces:** none (uses the existing app).

- [ ] **Step 1: The user adds credentials to `.env` themselves:** `ANTHROPIC_API_KEY=...` and `TEST_EMAIL=<their address>`.
  Never in chat. Restart `npm run dev`. Expected: the Connect page's Claude card shows "configured".
- [ ] **Step 2: Connect.** Detect `https://www.brevo.com`. The user pastes the Brevo API key and clicks Save.
  Expected: ✓ saved, validated with a parameter-free read. Then Open login window → the user signs in → I'm signed in.
  Expected: ✓ connected, `appOrigin` `https://app.brevo.com`.
- [ ] **Step 3: Set up test data.** In Brevo, through the UI or the Brevo account MCP if the user added it, create a
  list named `Newsletter` if it is missing.
- [ ] **Step 4: Record.** Catalog → Record a flow. The user performs:
  - create list `mc-test-list-1`
  - rename it to `mc-test-list-1b`
  - create segment `mc-test-seg-1`
  - delete both

  Then ■ Stop. Expected: phases normalize → label → save, and the table shows ≥ 3 `private` or `both` actions, each
  with a capture.
- [ ] **Step 5: Gate. A replayed private write must work.** New chat: *"Using a private action, create a list named
  mc-test-private-proof, then verify it."* Expected: a `binding: "private"` call with status 2xx, then a read, then
  a green verified chip. **If the write fails while private reads work (403, CSRF error):** stop, use
  superpowers:systematic-debugging on the header and body recipes (`server/discovery/authRecipe.ts`), and fix with a
  failing test before Task 2.
- [ ] **Step 6: Independent check.** Confirm `mc-test-private-proof` exists in the Brevo UI or via the Brevo account
  MCP. Then delete it.
- [ ] **Step 7: The brief's prompt.** New chat: *"Create a contact for Eduardo (eduardo@example.com) and add him to
  the Newsletter list."* Expected: a list lookup by name, then create + add-to-list, then a verified chip.
- [ ] **Step 8: Record the run ids and outcomes in `NOTES.md`.** Run `npm run check:secrets` (expected: exit 0). Look
  through one capture by hand for the user's own name, company or real email. Any hit is input for Task 2.
- [ ] **Step 9: Commit** `chore: first live Brevo run: private captures and fresh-agent replays`.

### Task 2: Evidence keeps structure, not the user's data

**Files:**
- Create: `server/catalog/shape.ts`
- Modify:
  - `server/discovery/job.ts` (`captureFrom`)
  - `server/agent/loop.ts:107-129` (stored replay body, `evidence`)
  - `server/agent/verify.ts` (add `verificationEvidence`)
  - `server/catalog/schema.ts` (`ReplayRunSchema.evidence`)
  - `web/src/pages/Catalog.tsx` (show `evidence`)
- Test:
  - Create `tests/catalog/shape.test.ts`
  - Modify `tests/agent/loop.test.ts`, `tests/discovery/job.test.ts`

**Interfaces:**
- Produces:
  - `shapeOf(v: unknown): unknown`. Strings become `"<string>"`; integers `"<integer>"`; other numbers `"<number>"`;
    booleans `"<boolean>"`; `null` stays `null`. Arrays become `[shapeOf(first item)]` (`[]` when empty). Objects keep
    keys and shape their values, to depth 8.
  - `keepTestValues(v: unknown): unknown`. Keeps numbers, booleans, `null`, strings starting `mc-test-`, and emails
    `@example.(com|org|net)`. Every other string becomes `"<string>"`. Keys are kept.
  - `verificationEvidence(w: WriteEvidence, r: ReadEvidence): string | null`: the distinctive value or id that made
    `isVerifiedBy` true (`"id 42"`, `"eduardo@example.com"`, `"lookup answered 404"`), else `null`.
    `isVerifiedBy(w, r)` becomes `verificationEvidence(w, r) !== null`.
  - `ReplayRun.evidence?: string`.

- [ ] **Step 1: Write failing tests.**

```ts
test("shapeOf keeps keys and types only", () => {
  expect(shapeOf({ id: 7, name: "Felipe Co", tags: ["vip", "x"], ok: true, n: null, price: 1.5 }))
    .toEqual({ id: "<integer>", name: "<string>", tags: ["<string>"], ok: "<boolean>", n: null, price: "<number>" });
});
test("keepTestValues keeps only test data", () => {
  expect(keepTestValues({ name: "mc-test-list-1", owner: "Felipe", email: "eduardo@example.com", other: "a@acme.io", listIds: [2] }))
    .toEqual({ name: "mc-test-list-1", owner: "<string>", email: "eduardo@example.com", other: "<string>", listIds: [2] });
});
// tests/discovery/job.test.ts
test("saved captures carry request test values and response shapes only", async () => {
  // run the existing fixture discovery; then for every capture file:
  expect(JSON.stringify(cap.response.bodySample)).not.toMatch(/Newsletter|acme/);
});
// tests/agent/loop.test.ts (Review Focus 4)
test("stored replay body is a shape, yet the write is verified with evidence", async () => {
  // scripted: create contact eduardo@example.com → read returns { contacts: [{ email: "eduardo@example.com", firstName: "Eduardo" }] }
  expect(savedReplays[1].response.body).toEqual({ contacts: [{ email: "<string>", firstName: "<string>" }] });
  expect(savedReplays[0]).toMatchObject({ verifiedBy: { actionId: "contacts.getContactInfo" }, evidence: "eduardo@example.com" });
});
```

- [ ] **Step 2: Run** `npx vitest run tests/catalog/shape.test.ts tests/agent/loop.test.ts tests/discovery/job.test.ts`.
  Expected: FAIL (`shapeOf` not defined).
- [ ] **Step 3: Implement.**
  - `captureFrom`: request body → `keepTestValues`, `bodySample` → `shapeOf(sample(resBody))`. Redaction still runs
    afterwards.
  - Loop: `storedBody` → `shapeOf(...)`. When a write is verified, set `wr.evidence = verificationEvidence(w, read)`
    before `saveReplay`.
  - Catalog drawer: show "verified by <readActionId>: <evidence>".
  - Update `tests/catalog/redact.test.ts` only where it asserted sample values that are now shapes.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: all pass.
- [ ] **Step 5: Re-run Task 1's discovery files through the new scrub:** delete `catalog/brevo/captures/*`, then
  record one flow again. Run `npm run check:secrets` (expected: exit 0). Commit
  `feat: committed evidence keeps structure and test values only`.

### Task 3: Explorer safety guard (pure)

**Files:**
- Create: `server/explore/guard.ts`
- Test: `tests/explore/guard.test.ts`

**Interfaces:**
- Produces:

```ts
export type GuardState = { productDomain: string; testEmail?: string; createdIds: Set<string>; deletedIds: Set<string>; blocked: { method: string; url: string; reason: string }[] };
export type GuardRequest = { method: string; url: string; body?: string };
export type GuardDecision = { allow: true } | { allow: false; reason: string };
export function newGuardState(productDomain: string, testEmail?: string): GuardState;
export function guardRequest(r: GuardRequest, s: GuardState): GuardDecision;
export function noteResponse(r: GuardRequest, status: number, body: string | undefined, s: GuardState): void;
export function checkTypedText(text: string, field: { role: string; type?: string; name?: string; placeholder?: string }, s: GuardState): GuardDecision;
export function leftovers(s: GuardState): string[]; // createdIds − deletedIds
```

Rules, applied in order. `own(r)` means the URL path segments, query values or JSON body values contain an id in
`createdIds`, or the URL or body contains `mc-test-`.
1. A request whose registrable domain ≠ `productDomain` → allow.
2. A path matching `/(^|\/)(events?|track|collect|rum|telemetry|metrics|analytics|log)(\/|$)/i` → allow.
3. DESTRUCTIVE (any method, **GET included**): method `DELETE`, or a path matching
   `/delete|remove|purge|unsubscribe|blacklist|blocklist|archive|deactivate|cancel|empty|reset/i` → allow only if
   `own(r)`. Reason: "destructive request on an object the explorer did not create".
4. SEND: path matching `/send|schedule|test-?mail|dispatch|enviar/i` with a non-GET method → allow only if
   `testEmail` is set, the body contains it, and the body contains no other email address. Reason: "sending is
   limited to a test email to TEST_EMAIL" (or "set TEST_EMAIL in .env" when unset).
5. GET, HEAD, OPTIONS → allow.
6. A POST whose path matches `/search|query|count|list(ing)?|filter|lookup|preview|validate|exists|stats|aggregate|suggest|autocomplete/i` → allow.
7. PUT or PATCH → allow only if `own(r)`.
8. Any other POST → allow only if the body contains `mc-test-`. Reason: "creates must use mc-test- names".

Each block is appended to `s.blocked`.

`noteResponse`:
- On a 2xx POST whose body contains `mc-test-`: add every value under keys matching `/^(id|_id|uuid)$|Id$/` (string
  or integer) in the JSON response to `createdIds`. Also add numeric or uuid path segments of the request URL.
- On an allowed 2xx DESTRUCTIVE request: add the own ids it named to `deletedIds`.

`checkTypedText` allows:
- `field.role === "searchbox"`, or name or placeholder matching `/search|pesquis|busca|filtr|procur/i`
- text starting with `mc-test-`
- text equal to `testEmail`

Everything else gets "type only mc-test- values, TEST_EMAIL, or search terms".

- [ ] **Step 1: Write failing tests.**

```ts
const s = () => newGuardState("brevo.com", "me@mine.dev");
test("third-party and telemetry pass", () => {
  expect(guardRequest({ method: "POST", url: "https://api.amplitude.com/2/httpapi", body: "{}" }, s())).toEqual({ allow: true });
  expect(guardRequest({ method: "POST", url: "https://metrics.brevo.com/collect", body: "{}" }, s())).toEqual({ allow: true });
});
test("destructive GET on a real object is blocked (Review Focus 1)", () => {
  expect(guardRequest({ method: "GET", url: "https://contacts-api.brevo.com/contact/unsubscribe?id=7" }, s()).allow).toBe(false);
});
test("create needs mc-test-, then its id may be renamed and deleted", () => {
  const st = s();
  expect(guardRequest({ method: "POST", url: "https://contacts-api.brevo.com/lists", body: '{"name":"Spring"}' }, st).allow).toBe(false);
  const create = { method: "POST", url: "https://contacts-api.brevo.com/lists", body: '{"name":"mc-test-a"}' };
  expect(guardRequest(create, st).allow).toBe(true);
  noteResponse(create, 201, '{"id":991}', st);
  expect(guardRequest({ method: "PUT", url: "https://contacts-api.brevo.com/lists/991", body: '{"name":"x"}' }, st).allow).toBe(true);
  expect(guardRequest({ method: "PUT", url: "https://contacts-api.brevo.com/lists/12", body: '{"name":"x"}' }, st).allow).toBe(false);
  const del = { method: "DELETE", url: "https://contacts-api.brevo.com/lists/991" };
  expect(guardRequest(del, st).allow).toBe(true);
  noteResponse(del, 204, undefined, st);
  expect(leftovers(st)).toEqual([]);
});
test("send only to TEST_EMAIL, alone", () => {
  const st = s();
  expect(guardRequest({ method: "POST", url: "https://campaign-api.brevo.com/campaign/5/sendTest", body: '{"emails":["me@mine.dev"]}' }, st).allow).toBe(true);
  expect(guardRequest({ method: "POST", url: "https://campaign-api.brevo.com/campaign/5/sendTest", body: '{"emails":["me@mine.dev","x@acme.io"]}' }, st).allow).toBe(false);
  expect(guardRequest({ method: "POST", url: "https://campaign-api.brevo.com/campaign/5/send", body: "{}" }, newGuardState("brevo.com")).allow).toBe(false);
});
test("read-like POST passes", () => expect(guardRequest({ method: "POST", url: "https://segments-api.brevo.com/segment/query", body: "{}" }, s()).allow).toBe(true));
test("typed text rule", () => {
  expect(checkTypedText("Spring sale", { role: "textbox", name: "Nome da lista" }, s()).allow).toBe(false);
  expect(checkTypedText("mc-test-spring", { role: "textbox" }, s()).allow).toBe(true);
  expect(checkTypedText("newsletter", { role: "textbox", placeholder: "Pesquisar" }, s()).allow).toBe(true);
  expect(checkTypedText("me@mine.dev", { role: "textbox", type: "email" }, s()).allow).toBe(true);
});
```

- [ ] **Step 2: Run** `npx vitest run tests/explore/guard.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement `server/explore/guard.ts`** with the rules above. Use `registrableDomain` from
  `server/config.ts`, and parse bodies as JSON when possible, else as text.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: code-enforced safety guard for the explorer`.

### Task 4: Explorer browser (snapshot, click, fill, goto, route guard)

**Files:**
- Create: `server/explore/browser.ts`
- Test: `tests/explore/browser.test.ts` (local `node:http` fixture site, in the style of `tests/discovery/crawler.test.ts`)

**Interfaces:**
- Consumes: Task 3's guard; `attachRecorder` (`server/discovery/recorder.ts`); `DENY` (`server/discovery/crawler.ts`);
  `StorageState`; `RawExchange`.
- Produces:

```ts
export type SnapshotEl = { n: number; role: string; name: string; tag: string; type?: string; href?: string; placeholder?: string };
export type Snapshot = { url: string; title: string; elements: SnapshotEl[]; text: string; tabs: number };
export class ExplorerBrowser {
  static launch(opts: { startUrl: string; storageState: StorageState; headless: boolean; guard: GuardState; loginHosts: string[];
    onExchange: (e: RawExchange) => void }): Promise<ExplorerBrowser>;
  snapshot(): Promise<Snapshot>;              // newest page; ≤ 150 elements; text ≤ 3000 chars
  screenshot(): Promise<Buffer>;              // jpeg, quality 60
  click(n: number): Promise<string>;          // "now at <url>" + any "blocked: <reason>" lines since the last call
  fill(n: number, text: string): Promise<string>; // refuses per checkTypedText without typing
  goto(url: string): Promise<string>;         // same registrable domain only, never DENY paths
  sessionExpired(): boolean;                  // newest page is on a login host
  close(): Promise<StorageState>;
}
```

- Snapshot numbering: visible `a, button, input, select, textarea, [role=button|link|tab|menuitem|checkbox|switch|option|combobox]`
  in DOM order, tagged with `data-mc-n`.
- The route guard is `context.route("**/*")`: it decides with `guardRequest` and aborts blocked requests with
  `"blockedbyclient"`.
- Recorded exchanges call `noteResponse`.
- After each action: wait for `networkidle` (3 s, timeout swallowed), and switch to the newest open page (Review Focus 3).

- [ ] **Step 1: Write failing tests.** The fixture site has:
  - `/lists`: a "Nova lista" button that opens an in-page modal with an input and a Save button. Save POSTs
    `/api/lists` with `{name}` and gets `{"id":55}` back.
  - A row "Real list" with a delete link that sends `DELETE /api/lists/1`.
  - A `target=_blank` link to `/help`.
  - `/login`.

```ts
test("snapshot numbers interactive elements", async () => { const s = await b.snapshot(); expect(s.elements.find(e => e.name === "Nova lista")).toBeTruthy(); });
test("fill refuses a non-test value and does not type it", async () => { expect(await b.fill(nameInput, "Spring")).toMatch(/mc-test-/); expect(await inputValue()).toBe(""); });
test("create with mc-test- is recorded and its id becomes deletable", async () => {
  await b.fill(nameInput, "mc-test-a"); await b.click(saveBtn);
  expect(ex.some(e => e.method === "POST" && e.url.endsWith("/api/lists"))).toBe(true);
  expect(guard.createdIds.has("55")).toBe(true);
});
test("delete of a real row is aborted and reported", async () => { expect(await b.click(realDelete)).toMatch(/blocked: destructive/); expect(serverSawDelete).toBe(false); });
test("new tab becomes the snapshot page (Review Focus 3)", async () => { await b.click(helpLink); expect((await b.snapshot()).url).toMatch(/\/help$/); });
test("goto refuses other domains and logout", async () => { expect(await b.goto("https://elsewhere.test/")).toMatch(/refused/); expect(await b.goto(base + "/logout")).toMatch(/refused/); });
test("sessionExpired on a login host", async () => { await b.goto(base + "/login"); expect(b.sessionExpired()).toBe(true); }); // loginHosts: ["127.0.0.1:<port>/login"] → match by host+path prefix
```

  Timeout: 60 000 ms per test file.
- [ ] **Step 2: Run** `npx vitest run tests/explore/browser.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `server/explore/browser.ts`.** `loginHosts` entries are `host` or `host/pathPrefix`.
  `sessionExpired` compares the newest page URL against them.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: guarded Playwright browser for the explorer`.

### Task 5: Explorer agent, discovery phase, API and UI

**Files:**
- Create: `server/explore/agent.ts`, `server/explore/prompt.ts`
- Modify:
  - `server/discovery/job.ts`: `"explore"` phase, `startExploration`, a `discoveredBy` parameter on `processExchanges`
  - `server/catalog/schema.ts`: `ActionSchema.discoveredBy`
  - `server/catalog/store.ts`: keep `cur.discoveredBy` when the incoming action has none
  - `server/llm.ts`: add `toolRunner` to the `LlmClient` type
  - `server/app.ts`: `POST /api/explore`
  - `web/src/api.ts`, `web/src/pages/Catalog.tsx`: Explore button, consent panel, step and token counters, a
    discoveredBy badge
- Test: `tests/explore/agent.test.ts`; modify `tests/discovery/job.test.ts` and `tests/api.test.ts`

**Interfaces:**
- Consumes: `ExplorerBrowser` (Task 4); `GuardState`, `leftovers` (Task 3); `processExchanges`; `loadStorageState`
  and `refs` (`server/connect/session.ts`).
- Produces:

```ts
// server/explore/agent.ts
export type ExploreBudget = { maxSteps: number; maxTokens: number };   // defaults 120, 1_500_000 (input+output)
export type ExploreResult = { exchanges: RawExchange[]; storageState: StorageState; leftovers: string[]; steps: number;
  usage: { input: number; output: number }; stopped: "finished" | "steps" | "tokens" | "cancelled" | "session_expired" };
export function explorerTools(b: Pick<ExplorerBrowser, "snapshot" | "screenshot" | "click" | "fill" | "goto" | "sessionExpired">,
  st: { steps: number; finished?: string }, onStep: (msg: string) => void): ReturnType<typeof betaZodTool>[];
  // tools: snapshot{}, screenshot{}, click{n}, fill{n,text}, goto{url}, finish{summary}; each call st.steps++;
  // when b.sessionExpired() after a call, return "SESSION_EXPIRED: stop and call finish"
export function runExplorer(opts: { appOrigin: string; storageState: StorageState; productDomain: string; testEmail?: string;
  loginHosts: string[]; headless: boolean; budget: ExploreBudget; signal: AbortSignal },
  deps: { client: LlmClient; launch?: typeof ExplorerBrowser.launch; onStep: (msg: string, steps: number, tokens: number) => void }): Promise<ExploreResult>;
// server/discovery/job.ts
export function startExploration(opts: { product: string; budget?: Partial<ExploreBudget> }, deps: Deps & { explore?: typeof runExplorer }): DiscoveryJob;
// DiscoveryEvent phase union gains "explore"; progress events use phase "explore" with done = steps, total = maxSteps.
// ActionSchema: discoveredBy: z.enum(["crawl", "explorer", "recording"]).optional()
```

- `runExplorer` iterates `for await (const message of runner)` on `client.beta.messages.toolRunner({ model: MODEL(),
  max_tokens: 16000, max_iterations: budget.maxSteps, output_config: { effort: "medium" }, system: EXPLORER_PROMPT,
  tools, messages: [{ role: "user", content: <goal with appOrigin and TEST_EMAIL status> ] , ...fallbackParams() })`.
- It adds up `message.usage` and breaks on the token cap, `signal.aborted` or `st.finished`.
- At the end it runs a cleanup turn ("delete every mc-test- object you created"), counted within the budget, then
  closes the browser.
- `EXPLORER_PROMPT` (`prompt.ts`) states:
  - the goal: map what a signed-in user can do, area by area from the navigation
  - for each area: open the list, open create forms, create one `mc-test-` object, edit it, delete it
  - only Send-test to TEST_EMAIL
  - blocked requests are final: never retry them
  - finish with a summary of the areas covered
- This task creates `fallbackParams(env = process.env)` in `server/llm.ts`, returning
  `{ betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }`, and uses it in the explorer and in
  `server/agent/loop.ts:147-149`. Task 8 adds the Bedrock branch.
- `startExploration`:
  - needs a connected session (else it throws "Web session not connected…")
  - emits `phase: "explore"`
  - calls `processExchanges(job, r.exchanges, r.storageState, appOrigin, deps, "explorer")`
  - saves the refreshed `storageState` to the vault
  - logs `warn` listing `leftovers`, and on `stopped === "session_expired"` logs "session expired: reconnect on the
    Connect page"
  - then `finish`
- `processExchanges` sets `discoveredBy` on every action it builds: `"crawl"` from `startDiscovery`, `"recording"`
  from `startRecording`.
- `POST /api/explore {product, consent: true, maxSteps?}`: 400 without `consent === true`, and 400 with `NO_LLM` when
  Claude is not configured. Returns `{jobId}`. Cancel uses the existing `/api/discovery/:jobId/cancel`.
- Catalog UI: the "✦ Let Claude explore" button opens an inline consent panel. It lists the four rules from the spec
  (`mc-test-` only, own objects only, test email only to TEST_EMAIL or not set, step/token caps) with Start and
  Cancel. While running it shows steps/maxSteps and tokens.

- [ ] **Step 1: Write failing tests.**

```ts
// tests/explore/agent.test.ts (fake browser, no network)
test("tools count steps and refuse after session expiry (Review Focus 2)", async () => {
  const b = fakeBrowser({ expiredAfter: 1 }); const st = { steps: 0 };
  const t = byName(explorerTools(b, st, () => {}));
  await t.click.run({ n: 3 });
  expect(await t.click.run({ n: 4 })).toMatch(/^SESSION_EXPIRED/); expect(st.steps).toBe(2);
});
test("runExplorer stops at the token cap and reports it", async () => {
  const client = fakeRunnerClient([msg({ usage: { input_tokens: 900_000, output_tokens: 1000 } }), msg({ usage: { input_tokens: 900_000, output_tokens: 1000 } }), msg({})]);
  const r = await runExplorer({ ...opts, budget: { maxSteps: 120, maxTokens: 1_500_000 } }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(r.stopped).toBe("tokens");
});
test("runner request carries model, effort and fallbacks, no forced tool_choice", () => {
  expect(client.runnerCalls[0]).toMatchObject({ model: "claude-opus-5-5", output_config: { effort: "medium" }, fallbacks: "default" });
  expect(client.runnerCalls[0].tool_choice).toBeUndefined();
});
// tests/discovery/job.test.ts
test("exploration saves private actions marked discoveredBy explorer and warns about leftovers", async () => {
  const job = startExploration({ product: "brevo" }, { ...deps, explore: async () => ({ exchanges: fixtureExchanges, storageState: ss, leftovers: ["991"], steps: 9, usage: { input: 1, output: 1 }, stopped: "finished" }) });
  await done(job);
  expect((await deps.store.load()).actions.filter(a => a.visibility !== "public").every(a => a.discoveredBy === "explorer")).toBe(true);
  expect(job.events.some(e => e.type === "log" && /991/.test(e.message))).toBe(true);
});
// tests/api.test.ts
test("POST /api/explore requires consent", async () => expect((await post("/api/explore", { product: "brevo" })).status).toBe(400));
```

- [ ] **Step 2: Run** `npx vitest run tests/explore tests/discovery/job.test.ts tests/api.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the files above. Use `betaZodTool` from `@anthropic-ai/sdk/helpers/beta/zod`. The
  screenshot tool returns an image content block. If the installed SDK's `run` cannot return content blocks (tsc
  error), drop the `screenshot` tool and note it in `NOTES.md`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Live smoke (user present):** Explore with `maxSteps: 30`. Expected:
  - steps count up in the UI, the browser window shows Claude working
  - ≥ 1 new private action with badge `explorer`
  - leftovers empty, or listed in the log
  - Brevo UI shows no `mc-test-` objects left; delete any by hand and record them in `NOTES.md`

  Then run `npm run check:secrets`.
- [ ] **Step 6: Commit** `feat: Claude explorer discovers private actions under code-enforced safety`.

### Task 6: UI polish (Detect progress, readable descriptions)

**Files:**
- Create: `web/src/text.ts`
- Modify: `web/src/pages/Connect.tsx`, `web/src/pages/Catalog.tsx`
- Test: `tests/web/text.test.ts`

**Interfaces:**
- Produces: `plainBlocks(md: string): { kind: "p" | "li"; text: string }[]`. It removes `**`/`__`/backticks, turns
  `- x` / `* x` items (inline ` - ` runs too) into `li`, and splits the rest into `p`.

- [ ] **Step 1: Failing test.**
  `expect(plainBlocks("Retrieves details. **Use this to:** - Get account info - Check plan")).toEqual([{kind:"p",text:"Retrieves details. Use this to:"},{kind:"li",text:"Get account info"},{kind:"li",text:"Check plan"}])`
- [ ] **Step 2: Run** `npx vitest run tests/web/text.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, and render the drawer description with it. While detecting, Connect shows "Looking for
  API specs and the login page… Ns", updated every second.
- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run build`. Expected: PASS.
- [ ] **Step 5: Commit** `fix: readable action descriptions and visible Detect progress`.

### Task 7: Docker with the in-app browser view

**Files:**
- Create: `Dockerfile`, `docker/entrypoint.sh`, `compose.yaml`, `.dockerignore`, `web/src/Viewer.tsx`
- Modify:
  - `server/config.ts`: `bindHost`
  - `server/index.ts`: listen on `bindHost()`
  - `server/app.ts`: status adds `viewerUrl`
  - `web/src/api.ts` (`Status.viewerUrl`)
  - `web/src/pages/Connect.tsx`, `web/src/pages/Catalog.tsx`: render `<Viewer>` while login, recording or explore
    runs
- Test: `tests/config.test.ts`, `tests/api.test.ts`

**Interfaces:**
- Produces: `bindHost(env = process.env): string` (`env.HOST ?? "127.0.0.1"`). `Status.viewerUrl: string | null`
  (`process.env.VIEWER_URL ?? null`).
- Image:
  - `FROM node:24-bookworm`
  - `apt-get install xvfb x11vnc novnc websockify fluxbox`
  - `npm ci`, `npx playwright install --with-deps chromium`, `npm run build`
  - `ENV HOST=0.0.0.0 DISPLAY=:99 VIEWER_URL=http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale`
  - `EXPOSE 5174 6080`
- `entrypoint.sh` starts:
  - `Xvfb :99 -screen 0 1366x900x24`
  - `fluxbox`
  - `x11vnc -display :99 -forever -shared -nopw -localhost -rfbport 5900`
  - `websockify --web /usr/share/novnc 6080 localhost:5900`

  then `exec npx tsx server/index.ts`.
- `compose.yaml`:
  - `ports: ["127.0.0.1:5174:5174", "127.0.0.1:6080:6080"]`
  - `volumes: ["./data:/app/data", "./catalog:/app/catalog"]`
  - `env_file: .env`
  - `user: "${UID:-1000}:${GID:-1000}"` (Review Focus 5). Set `HOME=/tmp` and the Playwright browsers path so a
    non-root user can run Chromium.

- [ ] **Step 1: Failing tests:**
  - `expect(bindHost({})).toBe("127.0.0.1"); expect(bindHost({ HOST: "0.0.0.0" })).toBe("0.0.0.0")`
  - status returns `viewerUrl` when `VIEWER_URL` is set and `null` otherwise
  - the Host check still refuses `Host: evil.test`
- [ ] **Step 2: Run** `npx vitest run tests/config.test.ts tests/api.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the code changes and the Docker files.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Docker smoke.** The user installs the compose plugin once (`sudo apt install docker-compose-v2`).
  Then `docker compose up --build`. Expected:
  - `http://127.0.0.1:5174` shows Connect, Detect works
  - Open login window shows the Brevo login inside the page's viewer, and sign-in works there
  - `ss -ltn` shows 5174/6080 on `127.0.0.1` only
  - after `docker compose down`, `ls -l data` is owned by the host user, and `npm run dev` still opens the vault
- [ ] **Step 6: Commit** `feat: one-command Docker run with in-app browser view`.

### Task 8: AWS option (Bedrock provider + EC2 notes)

**Files:**
- Modify: `server/llm.ts`, `server/config.ts`, `server/app.ts` (`anthropicConfigured`), `server/agent/loop.ts:147-149`,
  `server/explore/agent.ts`, `package.json` (add `@anthropic-ai/bedrock-sdk`), `.env.example`, `README.md`
- Test: create `tests/llm.test.ts`

**Interfaces:**
- Produces:
  - `provider(env = process.env): "anthropic" | "bedrock"` (`env.CLAUDE_PROVIDER === "bedrock"`)
  - `modelId(env = process.env): string`: on bedrock, `anthropic.${MODEL()}` unless it already starts with `anthropic.`
  - `fallbackParams(env = process.env): { betas?: string[]; fallbacks?: "default" }` (created in Task 5): gains a
    bedrock branch returning `{}`
  - `createClient()` returns `new AnthropicBedrockMantle({ awsRegion: env.AWS_REGION })` on bedrock
  - `anthropicConfigured()` on bedrock is true when `AWS_REGION` is set

- [ ] **Step 1: Failing tests:**
  - `expect(fallbackParams({ CLAUDE_PROVIDER: "bedrock" })).toEqual({})`
  - `expect(fallbackParams({})).toEqual({ betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })`
  - `expect(modelId({ CLAUDE_PROVIDER: "bedrock" })).toBe("anthropic.claude-opus-5-5")`
  - `tests/agent/loop.test.ts`'s existing fallbacks assertion still passes
- [ ] **Step 2: Run** `npx vitest run tests/llm.test.ts tests/agent/loop.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Use `modelId()` and `...fallbackParams()` in the loop, the labeller and the explorer.
  Run `npm i @anthropic-ai/bedrock-sdk`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS. The typecheck must show that the Mantle client
  has `beta.messages.create`, `messages.parse` and `beta.messages.toolRunner`. If one is missing, keep that path
  first-party only, make the UI show "not available on Bedrock", and note it in `NOTES.md`.
- [ ] **Step 5: README "Run on AWS":**
  - `CLAUDE_PROVIDER=bedrock`, `AWS_REGION`, and model access in the Bedrock console
  - one EC2 instance with Docker and an IAM role with Bedrock invoke
  - `docker compose up -d` on it
  - `ssh -L 5174:127.0.0.1:5174 -L 6080:127.0.0.1:6080 ec2-user@<host>`, then open `http://127.0.0.1:5174` locally

  Note that a hosted multi-user version is out of scope, and why. Record in `NOTES.md` whether Bedrock was tested
  live.
- [ ] **Step 6: Commit** `feat: Amazon Bedrock provider and AWS run notes`.

### Task 9: Cost and latency in the replay report

**Files:**
- Modify: `server/agent/loop.ts` (`ChatState.usage`), `scripts/replay-suite.ts`
- Test: `tests/agent/loop.test.ts`

**Interfaces:**
- Produces:
  - `ChatState.usage: { input: number; output: number; cacheRead: number }`. Each response's `usage` adds to it
    (`input_tokens`, `output_tokens`, `cache_read_input_tokens`).
  - `estimateCostUsd(u) = (u.input * 4 + u.output * 20 + u.cacheRead * 0.2) / 1e6` (Claude Opus 5.5 rates), exported
    from `scripts/replay-suite.ts`.
- `REPLAY_REPORT.md` adds the columns `tokens in/out`, `est. $` and `seconds`, plus a totals line with the success
  rate.

- [ ] **Step 1: Failing test:** scripted responses with usage `{ input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 50 }` ×2 → `chat.usage` equals `{ input: 200, output: 20, cacheRead: 100 }`.
- [ ] **Step 2: Run** `npx vitest run tests/agent/loop.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: tokens, cost and latency per replay`.

### Task 10: Evidence run, second account and docs (checkpoint 5, user present)

**Files:**
- Modify: `README.md`, `NOTES.md`
- Generated: `catalog/brevo/*`, `catalog/brevo/REPLAY_REPORT.md`

- [ ] **Step 1: Full exploration** on the user's account (default budget). Afterwards, confirm through the Brevo
  account MCP or the UI that no `mc-test-` objects are left.
- [ ] **Step 2: Replay suite.** Run `npm run replay:suite -- --product brevo --limit 400` (reads), then
  `npm run replay:suite -- --product brevo --writes --visibility private`. Then
  `npm run replay:suite -- --product brevo --writes --limit 60`. Expected: `REPLAY_REPORT.md` with per-run tokens,
  cost and seconds. Every private action has a capture and a fresh-agent mark.
- [ ] **Step 3: Benchmark line.** Count the tools Brevo's account MCP exposes, compare with the catalog's public,
  private and both counts, and record both in `NOTES.md` (facts only).
- [ ] **Step 4: Second account** (if the user creates a second free Brevo account): `docker compose up`, connect that
  account, then run the Eduardo prompt and one private action from the committed catalog, without running
  discovery. Record the outcome. Any account-specific constant that broke the run gets a failing test and a fix in
  `server/discovery/authRecipe.ts` or `label.ts`.
- [ ] **Step 5: README:**
  - Quick start with Docker first and `npm run dev` second
  - explorer and its safety rules
  - AWS
  - Brevo MCP as a test aid
  - updated known gaps: serving the catalog as an MCP server, JS-bundle endpoint mining, OAuth, session refresh

  `NOTES.md`: facts only (no email text).
- [ ] **Step 6: Run** `npm test && npm run typecheck && npm run check:secrets`. Expected: all pass, exit 0.
- [ ] **Step 7: Commit** `docs: replay evidence, Docker and explorer docs`.
