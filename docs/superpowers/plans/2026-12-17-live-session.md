# Live Session Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove what the brief asks for on the user's real Brevo account: private actions discovered, one run by a fresh
agent and verified, with the evidence committed. Then the replay suites, a Docker smoke test and the README merge.

**Architecture:** No new features. The app on `main` (PRs #1, #3, #4) runs against the live account with the user
present. Code changes only when a live step fails: each failure gets a failing test first (superpowers:systematic-debugging,
then superpowers:test-driven-development), on a branch `live-fixes`.

**Tech Stack:** the existing app (`npm run dev`), `npm run replay:suite`, `npm run py -- …`, Docker compose.

**Spec:** `docs/superpowers/specs/2026-12-17-explorer-docker-design.md` (live runs, evidence), the brief in `docs/brief/`.
This plan replaces Tasks 1 and 10 of `docs/superpowers/plans/2026-12-17-explorer-docker.md`. Neither has been run;
its Tasks 2–9 are merged.

## Global Constraints

- The user types every credential (API keys, `TEST_EMAIL`, the Brevo password) into `.env`, the app's Connect page or the
  login browser. Nothing goes through chat. No value from `data/` or `.env` is ever written to the repo.
- `npm run check:secrets` must pass before every commit that touches `catalog/`.
- Test data starts with exactly `mc-test-`. Test emails end in `@example.com`. The only send target is `TEST_EMAIL`, once.
- Before any step that spends money, state the expected cost and get a yes. Prices: `claude-opus-5-5` costs $4 per
  million input tokens and $20 per million output tokens.
- Never push or merge without asking. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- `NOTES.md` holds facts only. The submission email is written by the user alone.

## How the Anthropic key is used

The key sits in `.env`, which is gitignored. Only server-side processes read it when they start: `npm run dev`,
`npm run replay:suite` and `npm run py -- …`. It is never sent to the browser, never stored in the vault and never
written to `catalog/`. Usage is billed to the Claude Console organization that owns the key.

| Use | When | Expected cost |
|---|---|---|
| Labelling captured requests as business actions | after crawl, recording or exploration | cents per run |
| Chat: a fresh agent per chat with 3 catalog tools | each chat message | a few cents per turn |
| Explorer: Claude drives the browser | "Let Claude explore" | 12.5k tokens per step budget; 30 steps ≈ $1.50–2.50 (hard stop at 1.3× the cap); 120 steps ≈ $6–8 |
| Replay suite (TS, Python): a fresh agent per action | the suite scripts | measure on `--limit 10` first, then extrapolate |

## Review Focus

1. **The guard meets Brevo's real request shapes.** If it blocks every write (0 private writes found), the explorer covers
   reads only. Check: Task 2 Step 4 reads the "blocked:" list, and Task 3 (recording) covers the writes.
2. **The session expires mid-run.** Expected: the run stops as `session_expired`, the stored session is kept, and the log
   says to reconnect. Check: Task 2 Step 5.
3. **A private write is rejected (CSRF/403) while private reads work.** That is a header or body recipe gap. Check:
   Task 4 Step 2 gate, fixed test-first.
4. **The account keeps leftover `mc-test-` objects.** Check: Task 2 Step 6 and Task 6 Step 4, where the user looks in
   the Brevo UI.
5. **Account data in committed evidence** (a name typed into a prompt, a list name in a page URL). Check: Task 5 Step 2,
   a manual pass over the diff before commit.

---

### Task 1: Credentials and connection (user present)

**Files:** none (`.env` and `data/vault.enc` are gitignored).

- [ ] **Step 1: The user adds `TEST_EMAIL=<their own address>` to `.env`.** `ANTHROPIC_API_KEY` is already set.
- [ ] **Step 2: Restart `npm run dev`.** Run `curl -s http://127.0.0.1:5174/api/status/brevo`.
  Expected: `"anthropic":true`.
- [ ] **Step 3: Connect.** In the UI at http://127.0.0.1:5173, go to Connect, click Detect on `https://www.brevo.com`, then the
  user pastes their Brevo API key and clicks Save. Expected: ✓ saved (checked with a read). Next, click "Open login window";
  the user signs in and clicks "I'm signed in". Expected: ✓ connected, app `https://app.brevo.com`.
- [ ] **Step 4: Check.** Re-run the curl from Step 2. Expected: `"apiKey":true` and `"session":{"connected":true,…}`.
- [ ] **Step 5: Test data.** In Brevo's UI, the user creates a list named `Newsletter` if it is missing (the brief's prompt
  uses it).

### Task 2: First exploration, small and watched

**Files:** generated `catalog/brevo/catalog.json`, `catalog/brevo/captures/*.json` (committed in Task 5).

- [ ] **Step 1: Cost check.** State "30 steps, about $1.50–2.50" and get a yes.
- [ ] **Step 2: Run.** Catalog → "✦ Let Claude explore", steps 30. The user reads the consent rules and approves. The
  browser window opens (headed, not Docker). The user watches it and may cancel at any time.
- [ ] **Step 3: Outcome.** Expected log line: `Exploration ended (finished|steps) after N steps`, then normalize → label
  → save. The catalog table shows actions with the "found by explorer" badge.
- [ ] **Step 4: Read the blocked list in the log.** Sort each `blocked:` line into one of two groups: correct (a real
  object, sign-out, another site) or over-blocking (the explorer's own `mc-test-` object). Over-blocking that leaves
  every own-object write blocked goes to `live-fixes`: the captured URL and body shape become a failing case in
  `tests/explore/guard-final.test.ts`, then the fix. A rule is never loosened without a test that also keeps the
  real-object case blocked.
- [ ] **Step 5: If the run stopped as `session_expired`,** expect the warning "reconnect the web session". Reconnect
  (Task 1 Step 3) and retry once.
- [ ] **Step 6: Leftovers.** If the log lists ids not deleted, the user deletes those `mc-test-` objects in Brevo's UI.
  Expected: none remain.

### Task 3: Recording, which covers what the explorer missed

**Files:** generated `catalog/brevo/*`.

- [ ] **Step 1: Record.** Catalog → "● Record a flow". The user does the following:
  - create list `mc-test-list-1`
  - rename it to `mc-test-list-1b`
  - create segment `mc-test-seg-1`
  - delete both

  Then ■ Stop.
- [ ] **Step 2: Expected:** phases normalize → label → save, and ≥ 3 `private` or `both` actions exist (from either
  source), each with a capture.

### Task 4: A fresh agent runs a private action, verified (the brief's core requirement)

**Files:** generated `catalog/brevo/replays/*.json`.

- [ ] **Step 1: New chat:** *"Using a private action, create a list named mc-test-private-proof, then verify it."*
- [ ] **Step 2: Gate.**
  - **Expected:** a call with `binding: "private"` and status 2xx, then a read, then the green verified chip.
  - **If the write fails while private reads work (403, CSRF):** stop. Debug `server/discovery/authRecipe.ts` with
    superpowers:systematic-debugging, then fix it on `live-fixes`. The failing test uses the shape of the real capture.
- [ ] **Step 3: Independent check.** The user sees `mc-test-private-proof` in Brevo's UI, then deletes it.
- [ ] **Step 4: The brief's prompt.** New chat: *"Create a contact for Eduardo (eduardo@example.com) and add him to the
  Newsletter list."* Expected: a list lookup by name, then create + add-to-list, then a verified chip.
- [ ] **Step 5: The Python client, the second independent caller.** Run
  `npm run py -- run <private write id> --binding private --params '{"name":"mc-test-py-proof"}' --verify-with <read id> --yes`.
  Expected: 2xx, then "verified". Then delete `mc-test-py-proof` (with `npm run py -- cleanup` or the UI).

### Task 5: Commit the first evidence

**Files:** `catalog/brevo/catalog.json`, `catalog/brevo/captures/`, `catalog/brevo/replays/`,
`catalog/brevo/replays-python/`, `catalog/brevo/PYTHON_REPLAY.md`, `NOTES.md`.

- [ ] **Step 1:** Run `npm run check:secrets`. Expected: exit 0.
- [ ] **Step 2: Manual pass.** Run `git diff --stat catalog/`, then read one capture, one replay and one Python run looking
  for the user's name, company, real email or real list names. Each hit becomes a failing case in
  `tests/catalog/shape.test.ts` (or the redact test), then the fix, before anything is committed.
- [ ] **Step 3: `NOTES.md` "Live run" section.** Facts only: date, private action count by source (explorer or recording),
  the proof run ids, verified yes/no, and what got blocked.
- [ ] **Step 4: Commit** on branch `live-evidence`:
  `chore: first live Brevo run: private actions, fresh-agent proof, evidence`.

### Task 6: Replay suites

**Files:** `catalog/brevo/REPLAY_REPORT.md`, `catalog/brevo/replays/`, `catalog/brevo/replays-python/`,
`catalog/brevo/PYTHON_REPLAY.md`.

- [ ] **Step 1: Measure.** Run `npm run replay:suite -- --product brevo --limit 10`. Read the totals line: tokens, $ and
  seconds. Extrapolate to 400 reads and get a yes.
- [ ] **Step 2: Reads.** Run `npm run replay:suite -- --product brevo --limit 400`. Writes: run
  `npm run replay:suite -- --product brevo --writes --visibility private`, then
  `npm run replay:suite -- --product brevo --writes --limit 60` (cost stated first).
- [ ] **Step 3: Python.** Run `npm run py -- suite --limit 200`. Expected: `PYTHON_REPLAY.md` written.
- [ ] **Step 4: Cleanup.** Run `npm run py -- cleanup`; the user approves each delete. Then the user confirms in Brevo's UI
  that no `mc-test-` objects remain.
- [ ] **Step 5:** Run `npm run check:secrets`. Make the Task 5 Step 2 manual pass on a sample of 5 new files, then commit
  `chore: replay suites against the live account`.

### Task 7: Docker smoke (needs Docker access)

**Files:** fixes only, if needed: `Dockerfile`, `docker/entrypoint.sh`, `compose.yaml`.

- [ ] **Step 1: The user installs `docker-compose-v2`** and makes sure `docker info` works without sudo.
- [ ] **Step 2: Run.** `mkdir -p data && export UID GID=$(id -g) && docker compose up --build`.
  Expected: `API on http://0.0.0.0:5174`.
- [ ] **Step 3: Check.** Open http://127.0.0.1:5174. Expected: the UI loads, and Connect → Open login window shows the
  viewer with a connected noVNC session (the password comes from `VIEWER_URL`).
- [ ] **Step 4: Check.** Run `ls -l data/`. Expected: files are owned by the user, not root.
- [ ] **Step 5:** Any failure gets a fix on `live-fixes`, re-run from Step 2. Record the outcome in `NOTES.md`.

### Task 8: README merge and wrap-up

**Files:** `README.md`, `NOTES.md`.

- [ ] **Step 1: The user resolves the 2 README conflicts** from their rewrite (the stash `stash@{0}` holds their full
  text). These sections must survive in some form:
  - Run with Docker
  - Run on AWS
  - Python client
  - Why not Brevo's Python SDK or MCP server
  - Known gaps
- [ ] **Step 2: Check.** Run `grep -c '^<<<<<<<\|^>>>>>>>' README.md`. Expected: 0. Then check that every command in the
  README exists in `package.json` scripts.
- [ ] **Step 3:** Run `npm test && npm run typecheck && npm run check:secrets`. Expected: all pass.
- [ ] **Step 4: Commit** `docs: README rewrite`. Open PR(s) for `live-evidence` (and `live-fixes` if it exists) when the
  user says so. After that the user's `stash@{0}` can be dropped (`git stash drop`), only on their word.
