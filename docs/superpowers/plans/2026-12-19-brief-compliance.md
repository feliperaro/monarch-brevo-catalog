# Brief Compliance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the brief gaps found on 2026-12-19: discovery a reviewer can start and follow without signing in, the brief-03 private proof (or its documented gap), private replay marks, and reviewer docs.

**Architecture:** The discovery job's `full` mode becomes public OpenAPI → public JavaScript read (`server/discovery/jsRead.ts`, a TypeScript twin of `python/src/brevo_catalog/js_discovery.py`) → cross-check of the captured private actions, streamed as job events. The old signed-in crawl moves to an internal `crawl` mode the UI never offers. Brief 03 runs through the existing chat, executor and replay store once a session survives.

**Tech Stack:** TypeScript (Hono, React, Vitest), Python 3.12 (httpx, pytest), Playwright (sign-in window only).

**Spec:** `docs/superpowers/specs/2026-12-19-brief-compliance-design.md`

## Global Constraints

- Brief 06, verbatim: "Keep passwords, API keys and session data out of your repository, catalog and examples."
- The user enters every credential; never take a key, password or cookie through chat.
- No push, merge, visibility change or email without the user's explicit yes. The user writes the email alone.
- `npm run check:secrets` clean before any commit touching `catalog/`.
- Test data uses `mc-test-` and `@example.com`.
- Any model spend: state the cost and get a yes first (Opus 5.5: $4/M in, $20/M out).
- Code, commits, repo docs in English. Commit messages end with the two attribution lines.
- Never commit the local `SESSION_PROBE_OFF_TEMP` lines in `server/app.ts` / `server/index.ts`; Task 2 removes them.
- `js-discovery.json` shape is shared by Python and TS: `{ start, files, hosts: Record<string, number>, privateActions: { id, call, hostInPublicJs }[] }`.

## Review Focus

1. A public JS file that 404s or times out mid-read: the job keeps going and the file counts as read with no hosts (TS fetch returns "").
2. Cancel during the JavaScript phase: the job ends "cancelled" and writes no partial js-discovery.json.
3. No session and no saved app origin (fresh reviewer): discovery still runs, starting from `https://app.<registrable domain of productUrl>/`.
4. A stored log from an old crawl run (phases crawl/normalize/label) still renders in step 2.
5. Starting discovery with no Claude key configured: `full` and `publicOnly` run (no LLM needed); only `crawl` answers 400.

---

### Task 1: Run discovery without signing in, with progress

**Files:**
- Create: `server/discovery/jsRead.ts`
- Modify: `server/discovery/job.ts` (`DiscoveryEvent` phase union, `startDiscovery`), `server/app.ts` (`/api/discovery` NO_LLM check), `web/src/pages/Catalog.tsx` (buttons, `PHASES`), `web/src/api.ts` (`startDiscovery` mode type)
- Test: `tests/discovery/jsRead.test.ts`, `tests/discovery/job.test.ts`, `tests/api.test.ts`, `tests/web/discover-controls.test.ts`

**Interfaces:**
- Produces: `scriptUrls(html: string, pageUrl: string): string[]`, `chunkUrls(js: string, jsUrl: string): string[]`, `internalHosts(text: string, domain: string): Record<string, number>`, `readPublicJs(startUrl: string, fetchText: (u: string) => Promise<string>, opts: { maxFiles?: number; signal?: AbortSignal; onFile?: (url: string, n: number) => void }): Promise<{ start: string; files: number; hosts: Record<string, number> }>`, `crosscheck(actions: Action[], hosts: Record<string, number>): { id: string; call: string; hostInPublicJs: boolean }[]`, `appShellUrl(productUrl: string, appOrigin?: string): string` — all in `server/discovery/jsRead.ts`.
- Produces: phase `"javascript"` in `DiscoveryEvent`; `startDiscovery` mode `"full" | "publicOnly" | "crawl"`.

- [ ] **Step 1: Port the Python tests to `tests/discovery/jsRead.test.ts`**

Same fixtures and expectations as `python/tests/test_js_discovery.py` (SHELL, LOADER, BUNDLE strings; `chunkUrls` → `spa-mfe.99.0e25.js`, `spa-mfe.422.f565.js`; `internalHosts(BUNDLE, "brevo.com")` → `{ "contacts-api-v2.brevo.com": 1, "crm-backend-api.brevo.com": 1 }`; `readPublicJs` over the 6-page map → `files: 6`, three hosts, each URL fetched once; `maxFiles: 2` → `files: 2`; `crosscheck` rows as in Python). Plus:

```ts
test("a file that fails to load counts as read with no hosts; the read goes on", async () => {
  const r = await readPublicJs("https://app.brevo.com/", async (u) => { if (u.endsWith("main.js")) throw new Error("timeout"); return pages[u] ?? ""; }, {});
  expect(r.hosts["segments-api.brevo.com"]).toBe(1);
});
test("appShellUrl uses the saved app origin, else app.<domain>", () => {
  expect(appShellUrl("https://www.brevo.com", "https://app.brevo.com")).toBe("https://app.brevo.com/");
  expect(appShellUrl("https://www.brevo.com")).toBe("https://app.brevo.com/");
});
```

- [ ] **Step 2: Run** `npx vitest run tests/discovery/jsRead.test.ts` — Expected: FAIL, module not found.

- [ ] **Step 3: Implement `server/discovery/jsRead.ts`** with the same regexes as `js_discovery.py` (`_SCRIPT`, `_CHUNKMAP` with hash length 4–32, `_API_WORDS`, `_REMOTE`). `readPublicJs` checks `opts.signal?.aborted` before each fetch and throws `new Error("cancelled")`; a throwing `fetchText` counts as "".

- [ ] **Step 4: Run** the same command — Expected: PASS.

- [ ] **Step 5: Job test in `tests/discovery/job.test.ts`**

```ts
test("full discovery needs no session or model: public spec, then the public JavaScript, then the cross-check", async () => {
  await vault.delete("brevo:storageState");
  const job = startDiscovery({ product: "brevo", productUrl: "https://www.brevo.com", mode: "full" },
    { ...deps, client: null, crawlFn: async () => { throw new Error("must not crawl"); }, fetchText: async (u: string) => (u === "https://app.brevo.com/" ? '<script src="https://mfe.brevo.com/b.js"></script>' : BUNDLE) });
  await finished(job);
  const phases = job.events.filter((e) => e.type === "phase").map((e: any) => e.phase);
  expect(phases).toEqual(["public", "javascript", "save"]);
  expect(job.events.some((e: any) => e.type === "progress" && e.phase === "javascript")).toBe(true);
  const out = JSON.parse(readFileSync(join(store.dir, "js-discovery.json"), "utf8"));
  expect(out).toMatchObject({ start: "https://app.brevo.com/", hosts: { "contacts-api-v2.brevo.com": 1 } });
  expect(Array.isArray(out.privateActions)).toBe(true);
});
test("cancel during the JavaScript read ends 'cancelled' and writes no js-discovery.json", /* fetchText that cancels the job on its 2nd call */);
```

`Deps` gains `fetchText?: (u: string) => Promise<string>` (default: `fetch` with a 20 s timeout, `res.ok ? res.text() : ""`). The old crawl test changes its mode to `"crawl"`.

- [ ] **Step 6: Run** `npx vitest run tests/discovery/job.test.ts` — Expected: FAIL (phases are `["public","crawl",…]`).

- [ ] **Step 7: Implement in `startDiscovery`:** `full` = public phase, then `phase: "javascript"` with `onFile` → `progress { phase: "javascript", done: n, total: maxFiles (300), message: url }`, then `crosscheck` over the store's actions, one `log` line per private action (`"✓ <call>"` / `"· <call> (host not in public JS)"`), atomic write of `js-discovery.json` into `store.dir` after the read finishes, then `save` + `finish`. The old signed-in branch runs only for `crawl`.

- [ ] **Step 8: Run** the job tests — Expected: PASS.

- [ ] **Step 9: API + UI tests.** In `tests/api.test.ts`: `POST /api/discovery { mode: "full" }` with `client: null` → 200 (a job id); `{ mode: "crawl" }` with `client: null` → 400. In `tests/web/discover-controls.test.ts`: the page contains `Run discovery` and `Refresh public API`, still not `Let Claude explore`, `Record a flow`, `crawl up to`. Update the existing test that asserted `Run discovery` is absent.

- [ ] **Step 10: Run** them — Expected: FAIL. **Implement:** NO_LLM check only for `mode === "crawl"`; `Run discovery` (primary) calls `run("full")`; `PHASES = ["public", "javascript", "crawl", "normalize", "label", "save"]` with `crawl`, `normalize`, `label` optional (shown only when the log has them); the explanatory line says discovery reads the public spec and the app's public JavaScript, no sign-in needed. **Run** `npx vitest run && npm run typecheck && npm run build` — Expected: all pass.

- [ ] **Step 11: Commit** `feat(discovery): run discovery without signing in: public spec, public JavaScript, cross-check`.

### Task 2: Brief 03 — a fresh agent runs a private action (user-gated)

**Files:**
- Modify: `server/app.ts`, `server/index.ts` (remove `SESSION_PROBE_OFF_TEMP`), `web/src/pages/Connect.tsx` (expired copy), `NOTES.md` ("Proof (brief 03)" facts)

- [ ] **Step 1:** Ask the user to sign out of Brevo in every other browser, close all `brevo.com` tabs, then in Connect: Forget → Sign in → "I'm signed in". Within 10 s, run `$CLAUDE_JOB_DIR/tmp/browserfirst.mts` (read-only probe). Expected if the hypothesis holds: `node 200` for `contacts-api-v2.brevo.com/lists/get-lists`.
- [ ] **Step 2 (session lives):** remove the temp lines (liveness probe back on), restart, confirm Connect shows "✓ Signed in". In step 3, **New chat (fresh agent)**: "Duplicate my Newsletter list as mc-test-private-proof, then show me it exists." The agent must call `contactLists.duplicate` (private) and a list read; the chat shows the verified chip and the replay JSON. Record the run id, the request (redacted) and the verifying read in `NOTES.md` under "Proof (brief 03)". Commit the replay file and catalog replay mark after `npm run check:secrets`.
- [ ] **Step 2 (session dies anyway):** remove the temp lines all the same; write the gap in `NOTES.md` and README "Known gaps" with what was measured (cookie-only APIs: 200 with cookie, 403 without, 403 with API key; saved session refused within 9 s, even in a browser loading it). Commit.
- [ ] **Step 3:** The Connect expired message names the finding ("Brevo keeps one active session: sign out of Brevo in other browsers, then sign in here") only if Step 2 confirmed it. Commit `docs/fix: brief 03 proof` or `docs: brief 03 gap`.

### Task 3: Mark which private actions a fresh agent repeated (only if Task 2 succeeded)

- [ ] **Step 1:** Count the private/both read actions with no required inputs; estimate the suite cost (tokens per action from `tests/replay-cost.test.ts` estimator) and ask the user for a yes with the dollar figure.
- [ ] **Step 2:** Run `uv run --project python brevo-catalog suite --visibility private` then `--visibility both` (reads only: the suite skips writes unless `--writes`). Expected: each action's `replay.status` becomes `verified` or `failed`, with a replay file per run.
- [ ] **Step 3:** `npm run check:secrets` + a manual pass of the new replays for account data (names, emails other than `@example.com`); commit `chore(catalog): fresh-agent replays of private reads`.

### Task 4: Reviewer docs

**Files:** `README.md`, `NOTES.md`

- [ ] **Step 1:** README: Quick start / Walkthrough match the UI (1 Connect with connections, 2 Explore catalog with no-login Run discovery, 3 Ask the agent); a short "Assumptions" section ("sign in" in brief 04 = signing in to the reviewer's own Brevo account; the app has no accounts of its own and is local-only); "How private actions were found" (explorer captures, `app-map.md`, `js-discovery.json`, `brevo-catalog discover-js`); "Proof (brief 03)" from Task 2; Known gaps updated.
- [ ] **Step 2:** NOTES.md: remove the users/roles lines (99–104); add today's facts (cookie-only internal APIs, JS read numbers, connections). Facts only, no prose for the email.
- [ ] **Step 3:** Ask the user whether to merge their README text from `stash@{0}`; never rewrite their sentences.
- [ ] **Step 4:** Cold run: fresh clone into `$CLAUDE_JOB_DIR/tmp/cold`, follow the README literally (`npm ci`, `.env` from example, `npm run dev`), headless screenshots of the three steps, 0 console errors. Commit `docs: reviewer README for the final UI`.

### Task 5: Submission (2026-12-20, each step with the user's yes)

- [ ] **Step 1:** Full suites (`npx vitest run`, `uv run --project python pytest -q`), `npm run typecheck`, `npm run check:secrets`, a gitleaks-style history scan for `xkeysib-` and cookie names.
- [ ] **Step 2:** With a yes: merge `live-evidence` → `main`, push.
- [ ] **Step 3:** With a yes: make the repo public. The user sends the email.
