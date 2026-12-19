# Brief Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Meet every requirement of the brief, in its own order of importance, with evidence a reviewer can open in the repo.

**Architecture:** No new features. The app on branch `live-evidence` (408a9cc) runs against the user's real Brevo account with the user present. Code changes only when a live step fails: a failing test first (superpowers:systematic-debugging, then superpowers:test-driven-development). This plan replaces the open tasks of `docs/superpowers/plans/2026-12-17-live-session.md` (none of its Tasks 1–8 are complete) and puts `docs/superpowers/plans/2026-12-19-aws-deploy.md` last, as optional.

**Tech Stack:** the existing app (`npm run dev`), `npm run replay:suite`, `npm run py -- …`, `npm run check:secrets`.

**Spec:** the brief, `docs/brief/Monarch Take Home Brief LatamCent.pdf` (3 pages). Section numbers below (01–06) are the brief's.

## Schedule (deadline: submission email sent by 2026-12-20 15:00 local; now 2026-12-19 02:21)

Each task has a **cut-off**. A task not finished by its cut-off is cut back to its minimum (stated in the task) and the next task starts. The order is the brief's order of importance: the fresh-agent private proof (03) outranks coverage (04), which outranks deploy.

| Block | When | Tasks | Needs the user |
|---|---|---|---|
| A: live proof | 12-19 02:30 → 07:00 | 0, 1, 2, 3, 4, 5 | Yes, throughout (sign-in, recording, checks in Brevo) |
| Sleep | 12-19 07:00 → 13:00 | — | — |
| B: coverage | 12-19 13:00 → 19:00 | 6 | Only to approve costs and the cleanup deletes |
| C: reviewer path | 12-19 19:00 → 23:00 | 7, 8 | README approval, repo-access decision |
| D: optional deploy | 12-20 08:00 → 11:00 | 9 | Yes |
| E: submission | 12-20 11:00 → 15:00 | email (the user's alone) | Yes |

**Code freeze: 12-20 11:00.** After it, only README typos and evidence files.

## Where the repo stands against the brief (2026-12-19 02:21)

- `npm test`: 315 tests in 42 files pass; `npm run typecheck` is clean (checked 02:16).
- `catalog/brevo/catalog.json` is modified, not committed: a Detect at 2026-12-19T03:35Z added 9 public actions from the spec (`segments.*` ×7, `ecommerce.deleteProductAlert(s)`), 336 → 345. `segments.createSegment` is now public, so a recorded "create segment" should label as `both`.
- The README is stale: it says 152 TS tests, 215 Python tests and 336 public actions.

| Brief | Requirement | State |
|---|---|---|
| 01 | Public actions from the documented API | Done: 345 actions (OpenAPI + Postman), all `public` |
| 01 | Private actions beyond the API | **Missing: 0 private actions, 0 captures.** Explorer and recorder exist, never run live |
| 02.1 | Enter a URL, identify auth methods, guide connecting | Done in code; the API key is connected; the web session is not |
| 02.2 | Start discovery, follow progress, browse, label public/private/both | Done in code; only `public` exists in the data |
| 02.3 | Public and private actions through chat; which key and where | Public chat works; private untested; key docs in README |
| 03 | A fresh agent runs a private action programmatically, verified | **Missing** |
| 04 | Coverage: a fresh agent replays more of the catalog | **Missing: 0 replays** |
| 04 | Reliability: a capture per private action, mark which a fresh agent repeated | **Missing** (UI and format support it) |
| 04 | Web interface: sign in, follow discovery, browse, run actions | Done in code (login, roles, dashboard) |
| 05 | Repo the review team can access | **Missing: the GitHub repo is private;** nothing from `live-evidence` is pushed |
| 05 | Launch, model and workflow instructions | README has them; a reviewer's cold run was never tried; the user's README rewrite is still in `stash@{0}` |
| 05 | Catalog plus replay evidence | Catalog yes, replay evidence no |
| 05 | Email in the user's own words | The user's; Claude keeps `NOTES.md` facts only |
| 05 | Known gaps and what with more time | README section exists; must be updated after the live run |
| 06 | Own free Brevo account; no secrets in repo, catalog, examples | Yes; `check:secrets` guards it |

## Global Constraints

- The user types every credential (Brevo password, API keys, `TEST_EMAIL`, the app's admin password) into `.env`, the app or the login browser. Nothing goes through chat. No value from `data/` or `.env` is written to the repo.
- `npm run check:secrets` passes before every commit that touches `catalog/`.
- Test data starts with exactly `mc-test-`. Test emails end in `@example.com`. The only send target is `TEST_EMAIL`, once.
- State the expected cost and get a yes before any step that spends money. `claude-opus-5-5`: $4 per million input tokens, $20 per million output tokens.
- Never push, merge, change repo visibility or invite collaborators without the user's yes. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- `NOTES.md` holds facts only. The submission email is written by the user alone, without AI.
- Chat with the user in pt-BR; code, commits and repo docs in English.

## Review Focus

1. **The guard meets Brevo's real request shapes** and blocks every write: the explorer finds reads only. Expected: Task 3 (recording) still yields private writes. Check: Task 2 Step 4.
2. **The web session expires mid-run.** Expected: the run stops as `session_expired`, the log says to reconnect. Check: Task 2 Step 5.
3. **A private write gets 403/CSRF while private reads work** (a header or body recipe gap). Check: Task 4 Step 2 gate, fixed test-first.
4. **Account data in committed evidence** (the user's name, company, real list names, real email). Check: Task 5 Step 2 manual pass.
5. **A reviewer following the README cold fails at a step we never hit** (first admin, Brevo password sign-in, IP-restricted API key). Check: Task 7 Step 3, the fresh-clone run.
6. **The proof uses a `both` action through its private binding** and reads as "the API could do this anyway". Expected: the main proof is a `private`-only write. Check: Task 4 Step 0.
7. **Bearer-token APIs are not recognised** (`securitySchemes` of `type: http, scheme: bearer`, common outside Brevo): the probe shows no API-key card and ingest falls back to an `api-key` header. Brevo is unaffected. If Block C has an hour left: failing tests in `tests/` for the probe, ingest and executor with a bearer spec, then `apiKeySchemes` in `server/discovery/openapi.ts` returns `{ header: "Authorization", prefix: "Bearer " }` and the executor sends the prefix. Otherwise: one line in Known gaps.

---

### Task 0: Commit what is pending (cut-off 02:45)

**Files:** `catalog/brevo/catalog.json`, `docs/superpowers/plans/2026-12-19-aws-deploy.md`, `docs/superpowers/plans/2026-12-19-brief-completion.md`, `docs/superpowers/specs/2026-12-19-aws-deploy-design.md`.

- [ ] **Step 1:** `npm run check:secrets`. Expected: exit 0.
- [ ] **Step 2:** `git diff catalog/brevo/catalog.json | grep '^+      "id"'`. Expected: exactly the 9 ids listed above, all `"visibility": "public"`.
- [ ] **Step 3:** Commit: `chore: 9 public actions from Brevo's current spec; brief-completion and deploy plans`.

### Task 1: Connect the account (brief 02.1; user present; cut-off 03:15)

**Files:** none (`.env`, `data/` are gitignored).

- [ ] **Step 1:** Start `npm run dev` (it was stopped). Run `curl -s http://127.0.0.1:5174/api/auth/state`. Expected: `"setupNeeded":true`.
- [ ] **Step 2:** The user opens http://127.0.0.1:5173 and creates the first admin. Expected: the Chat screen.
- [ ] **Step 3:** Connect: the API key is already saved from `.env` (Expected on Connect: ✓ API key saved). Click "Open login window"; the user signs in with Brevo **email and password** (not Google: Google refuses automated browsers; use Brevo's "Forgot password" to set one if the account is Google-only), then clicks "I'm signed in". Expected: ✓ Signed in (`https://app.brevo.com`).
- [ ] **Step 4:** `curl` is not enough now (the API needs a session): check in the UI that Connect shows both ✓.
- [ ] **Step 5:** The user makes sure a list named `Newsletter` exists in Brevo (the brief's TRY IT prompt uses it).

### Task 2: Discovery by the explorer (brief 01, 02.2; cut-off 04:30; minimum: one run of the read-only crawl via "Run discovery")

**Files:** generated `catalog/brevo/catalog.json`, `catalog/brevo/captures/*.json` (committed in Task 5).

- [ ] **Step 1: Cost.** State "30 steps, about $1.50–2.50" and get a yes.
- [ ] **Step 2: Run.** Catalog → "✦ Let Claude explore", 30 steps. The user reads the consent rules, approves, and watches the browser; they may cancel.
- [ ] **Step 3: Expected:** `Exploration ended (finished|steps) after N steps`, then normalize → label → save; the table shows actions badged "found by explorer", and the visibility filter shows `private` or `both` rows.
- [ ] **Step 4: Blocked list.** Sort each `blocked:` log line: correct (a real object, sign-out, another site) or over-blocking (the explorer's own `mc-test-` object). Over-blocking of every own-object write becomes a failing case in `tests/explore/guard-shapes.test.ts` with the captured shape, then the fix; the real-object case beside it stays blocked.
- [ ] **Step 5:** If the run stopped as `session_expired`, reconnect (Task 1 Step 3) and retry once.
- [ ] **Step 6: Leftovers.** If the log lists objects not deleted, the user deletes those `mc-test-` objects in Brevo. Expected: none remain.

### Task 3: Discovery by recording (brief 01: what the explorer missed; cut-off 05:15; minimum: create and delete one list)

- [ ] **Step 1:** Catalog → "● Record a flow". The user creates list `mc-test-list-1`, renames it `mc-test-list-1b`, creates segment `mc-test-seg-1`, deletes both, then ■ Stop.
- [ ] **Step 2: Expected:** normalize → label → save, and at least 3 `private` or `both` actions in total (explorer + recording), each with a capture button in the Catalog detail.

### Task 4: A fresh agent runs a private action, verified (brief 03, 02.3; cut-off 06:30; minimum: Steps 1–4. This is the one task that is never cut: if it fails, Block A runs over into the sleep slot)

**Files:** generated `catalog/brevo/replays/*.json`, `catalog/brevo/replays-python/`, `catalog/brevo/PYTHON_REPLAY.md`.

- [ ] **Step 0: Pick the proof action.** In the Catalog, filter `private` (not `both`): choose a create or update whose effect is reversible and visible in Brevo's UI. A `both` action (e.g. create list, which matches the public `createList`) only proves a private binding of something the API already does; the brief's point is actions *beyond* the API, so the main proof is private-only. Write the chosen id in `NOTES.md`. If no private-only write exists, record one in Task 3 (a setting or a UI-only operation) before going on.
- [ ] **Step 1:** New chat (fresh agent), in plain language for the action chosen in Step 0, with `mc-test-private-proof` as the name or value, then *"…and verify it."* The `both` list case stays as a second, smaller proof: *"Using the private binding, create a list named mc-test-private-list, then verify it."*
- [ ] **Step 2: Gate.** Expected: an `execute_action` call with `binding: "private"`, status 2xx, then a read, then the green verified chip. If the write fails (403/CSRF) while private reads work: stop, debug `server/discovery/authRecipe.ts`, failing test from the real capture's shape, then the fix.
- [ ] **Step 3:** The user sees `mc-test-private-proof` in Brevo's UI (independent check), then deletes it. Before deleting, take two screenshots into `docs/screenshots/`: `proof-chat-verified.jpg` (the chat with the `[private]` tool card open and the green verified chip) and `proof-brevo-ui.jpg` (the object in Brevo, the user's name, email and account bar cropped out).
- [ ] **Step 4: TRY IT.** New chat: *"Create a contact for Eduardo (eduardo@example.com) and add him to the Newsletter list."* Expected: list lookup by name, create, add to list, verified chip.
- [ ] **Step 5: Second, independent caller.** `npm run py -- run <private write id> --binding private --params '{"name":"mc-test-py-proof"}' --verify-with <read id> --yes`. Expected: 2xx, then "verified". Delete `mc-test-py-proof` (`npm run py -- cleanup` or the UI).
- [ ] **Step 6: Agent role.** Invite a test agent user (`mc-test-agent`), sign in as them in a private window, ask for a delete. Expected: ⛔ blocked by this app, nothing sent to Brevo, the dashboard shows it.

### Task 5: Commit the first evidence (brief 05, 06; cut-off 07:00)

**Files:** `catalog/brevo/`, `NOTES.md`.

- [ ] **Step 1:** `npm run check:secrets`. Expected: exit 0.
- [ ] **Step 2: Manual pass.** `git diff --stat catalog/`; read one capture, one replay and one Python run for the user's name, company, real email or real list names. Each hit becomes a failing redaction test, then the fix, before anything is committed.
- [ ] **Step 3: `NOTES.md` "Live run":** facts only: date, private action count by source, proof run ids, verified yes/no, what was blocked.
- [ ] **Step 4: Commit** on `live-evidence`: `chore: first live Brevo run: private actions, fresh-agent proof, evidence`.

### Task 6: Replay suites (brief 04 Coverage and Reliability; 12-19 13:00 → cut-off 19:00; minimum: Steps 2, 5, 6, i.e. every private action replayed by a fresh agent, cleaned up and committed)

**Files:** `catalog/brevo/REPLAY_REPORT.md`, `catalog/brevo/replays/`, `catalog/brevo/replays-python/`, `catalog/brevo/PYTHON_REPLAY.md`.

- [ ] **Step 1: Measure.** `npm run replay:suite -- --product brevo --limit 10`. Read the totals (tokens, $, seconds), extrapolate to the full run, get a yes.
- [ ] **Step 2: Private first:** `npm run replay:suite -- --product brevo --writes --visibility private`. Expected: every private action has a run; `REPLAY_REPORT.md` marks which a fresh agent repeated.
- [ ] **Step 3: Public:** reads `--limit 400`, then writes `--writes --limit 60` (cost stated first).
- [ ] **Step 4: Python:** `npm run py -- suite --limit 200`. Expected: `PYTHON_REPLAY.md` written.
- [ ] **Step 5: Cleanup:** `npm run py -- cleanup`, the user approves each delete and confirms in Brevo that no `mc-test-` objects remain.
- [ ] **Step 6:** `check:secrets` + the Task 5 Step 2 pass on 5 new files, then commit `chore: replay suites against the live account`.

### Task 7: Instructions a reviewer can follow (brief 05; cut-off 12-19 22:00)

**Files:** `README.md`, `NOTES.md`.

- [ ] **Step 1: README merge.** The user's rewrite (`stash@{0}`, draft in `.superpowers/sdd/2026-12-17-live-session/README-merge-draft.md`) becomes the README, keeping: Quick start, Users and roles, Run with Docker, Python client, Why not Brevo's SDK or MCP, Known gaps. The user's own sentences are not rewritten; the user approves the result.
- [ ] **Step 1b: Numbers.** Replace the stale counts with the ones measured now: TS tests (`npx vitest run | grep Tests`), Python tests (`cd python && uv run pytest -q | tail -1`), public actions (345 or the current count), private and both counts, replayed and verified counts from `REPLAY_REPORT.md`.
- [ ] **Step 1c: "Proof (brief 03)" section** in the README, after "Proving it end to end": the action id and why it is beyond the public API, the chat prompt used, links to its capture (`catalog/brevo/captures/…`), the write replay and the verifying read (`catalog/brevo/replays/…`, showing `freshAgent: true` and `verifiedBy`), the Python client's independent run, and the two screenshots from Task 4 Step 3. Three checks, each named: the agent's read-after-write, Brevo's own UI, a second caller that shares no code.
- [ ] **Step 2: Known gaps** updated from the live run (what was blocked, what was not replayed, what deploy would add).
- [ ] **Step 3: Cold run as a reviewer.** Clone the branch into the scratchpad, follow the README literally with `APP_ROOT` there and another port, up to the login screen and Connect. Every step that fails or needs knowledge not in the README gets fixed in the README. Every command in it exists in `package.json`.
- [ ] **Step 4:** `npm test && npm run typecheck && npm run check:secrets`. Expected: all pass. Commit `docs: README for reviewers`.

### Task 8: Repo access (brief 05; cut-off 12-19 23:00; never cut: without it there is no submission)

- [ ] **Step 1: Ask the user:** make `feliperaro/monarch-brevo-catalog` public, or keep it private and add the reviewers as collaborators (they name the accounts). Wait for the answer.
- [ ] **Step 2: With a yes:** push `live-evidence`, open a PR into `main`, and merge only on the user's word. Then do what Step 1 chose. Expected: the repo link opens for someone outside the account (the user checks in a private window).
- [ ] **Step 3:** After the merge, the user may drop `stash@{0}`, only on their word.

### Task 9 (optional, only with time left): deploy (12-20 08:00 → cut-off 11:00, the code freeze; if Tasks 4, 6 or 8 are not done by 08:00, skip it and say so in Known gaps)

- [ ] **Step 1:** Re-read `docs/superpowers/specs/2026-12-19-aws-deploy-design.md` against the brief: 02.1 says reviewers connect **their own** account, so a shared instance would hold the reviewer's Brevo session. Decide with the user whether to deploy, and for whom.
- [ ] **Step 2:** If yes, run `docs/superpowers/plans/2026-12-19-aws-deploy.md`.
- [ ] **Hand-off:** the submission email is the user's. Point them to `NOTES.md` for facts (dates, counts, run ids) and to `docs/superpowers/` as the record of how AI was used.
