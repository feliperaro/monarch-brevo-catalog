# Reviewer Journey Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Take the reviewer's whole path through the app, from a clean clone to a verified private action in chat, and fix every point where it stalls.

**Architecture:** Two code tasks close the remaining first-impression findings. Then four live tasks walk the journey in order: Connect, Explore, Ask the agent, narrow width. Each live task follows one loop. Do the step, write what was seen in the reviewer-sim notes, and if a step breaks, write a failing test, fix it, and commit. The notes are the record; a commit happens only when a step breaks.

**Tech Stack:** React 19 + Vite, Hono on Node, Vitest (node environment, `renderToStaticMarkup`), headless Playwright for screenshots.

**Spec:** `docs/brief/Monarch Take Home Brief LatamCent.pdf`, sections 02.1–02.3, 03 and 04. Section 04's test: "Can we sign in, follow discovery, browse the catalog and run public and private actions through chat?" The open findings come from the gitignored reviewer-sim notes, `.superpowers/review/2026-12-20-reviewer-sim.md` (#1, #2, #5).

## Global Constraints

- Work on `live-evidence` in the shared checkout. Never switch branches, push, merge or change repo visibility. Only the "Monarch-brevo-catalog project" session pushes, and only after its gate and the user's yes.
- Code from Tasks 1–2 is committed with a green tree by 05:45 for the 06:00 push. A fix found in Tasks 3–6 is committed by 10:45, before the 11:00 freeze, and goes through that session's gate again.
- Don't edit these files, which belong to other sessions: `server/explore/`, `server/discovery/label.ts`, `server/discovery/job.ts`, `catalog/brevo/catalog.json`, `tests/catalog/resources.test.ts`, `README.md`. A finding in one of them goes to its owner by SendMessage.
- The user pastes their Brevo API key and signs in themselves. Claude never types a key or password.
- Live writes to Brevo use `mc-test-` names and `@example.com` addresses. Chat spend is limited to the two tests and one approval test the user approved (a few cents).
- Say "the model", never "Claude", for the LLM in UI copy and docs.
- Committed docs hold no personal data and no local scratch paths. Screenshots and notes stay in `.superpowers/review/` (gitignored).
- Full check after every code commit: `npx vitest run && (cd python && uv run pytest -q) && npm run typecheck`.

## Review Focus

1. **A failed or cancelled discovery on this machine.** Step 2 must stay unchecked: only a last run that ended in `done` counts (Task 1 test 2).
2. **A product with public actions only.** Step 2 keeps its existing "Only public actions so far: run discovery…" hint, whether or not discovery ran (Task 1 test 3).
3. **The session expires right after sign-in.** A 12-19 run showed "Session expired" at once. Task 3 watches for it, and if it happens again, captures `/api/connections` before any fix.
4. **A 390px wide phone screen.** Each step must stay readable, with no horizontal page scroll (Task 6).
5. **The key is saved, then the IP is blocked again later.** The chat must name the IP block, not a generic failure. Task 5 checks the error text if it happens.

---

### Task 1: Step 2 is not ✓ until discovery has run on this machine (finding #1)

**Files:**
- Modify: `server/app.ts:183-194` (the `/api/dashboard` route)
- Modify: `web/src/api.ts:12-15` (`Dashboard`)
- Modify: `web/src/steps.ts` (`stepState`)
- Modify: `web/src/App.tsx:45` (pass the new field)
- Test: `tests/activity.test.ts` (dashboard route), `tests/web/steps.test.ts`

**Interfaces:**
- Produces: the dashboard JSON gains `discovered: boolean`. It is true when `deps.jobLogFile` exists for the workspace product and `readJobLog` (from `server/discovery/jobLog.ts`) returns a log whose last event has `type: "done"`.
- Produces: `stepState(status, catalog, activity, discovered = false)`.

- [ ] **Step 1: Write the failing tests**

In `tests/activity.test.ts`, test "dashboard says discovered only after a run that ended done". Write a job log whose events end in `{type:"done",…}` → `discovered === true`. A log ending in `{type:"error",message:"cancelled"}` → `false`. No log file → `false`.

In `tests/web/steps.test.ts`:
- "a shipped catalog is not a discovery". `stepState(status, {public:339,private:26,both:6}, null, false).discover` gives state `"todo"` and hint `"Shipped catalog: 371 actions. Run discovery to see how they were found."`.
- "a discovery that ended done checks step 2". The same call with `true` gives `"done"` and the existing hint `"371 actions: 339 public · 26 private · 6 both."`.
- "public only keeps its hint". `stepState(status, {public:324,private:0,both:0}, null, true).discover.hint` gives `"Only public actions so far: run discovery to find the private ones."`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/activity.test.ts tests/web/steps.test.ts`
Expected: FAIL. `discovered` is undefined, and the shipped catalog reads `"done"`.

- [ ] **Step 3: Implement**

Add `discovered` to the route and to `Dashboard`. Add the fourth parameter to `stepState`. Pass `dash?.discovered ?? false` in `App.tsx`. `firstOpenStep` stays as it is: after Connect, the app now opens on step 2, which is the brief's order.

- [ ] **Step 4: Run the tests and the full check**

Run: `npx vitest run tests/activity.test.ts tests/web/steps.test.ts`, then the full check.
Expected: PASS, all green.

- [ ] **Step 5: Commit**

```bash
git add server/app.ts web/src/api.ts web/src/steps.ts web/src/App.tsx tests/activity.test.ts tests/web/steps.test.ts
git commit -m "fix(steps): the shipped catalog does not check step 2; a discovery run here does"
```

### Task 2: The first screen says what this is, and Detect's count matches discovery's wording (findings #5, #2)

**Files:**
- Modify: `web/src/pages/Connect.tsx:40` (the Detect info line) and the no-connection view
- Test: `tests/web/connect-cards.test.ts`

**Interfaces:**
- Produces: `export function detectedLine(r: { specUrls: string[]; publicActions: number }): string` in `web/src/pages/Connect.tsx`.
- Produces: `export function Intro()`, rendered above the URL form only while there are no connections.

- [ ] **Step 1: Write the failing tests**

- "detect names documented operations, not catalog actions". `detectedLine({specUrls: Array(15).fill("u"), publicActions: 324})` gives `"Found 15 OpenAPI specs with 324 documented operations."`. One spec gives `"Found 1 OpenAPI spec with …"`. Zero operations gives `"No public API spec found."`.
- "the intro names the three steps". `renderToStaticMarkup(<Intro/>)` contains `"Connect a product, explore what it can do, then ask the agent to do it."`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/web/connect-cards.test.ts`
Expected: FAIL. `detectedLine` and `Intro` are not exported.

- [ ] **Step 3: Implement**

`Connect.tsx:40` uses `setInfo(detectedLine(r))`. `Intro` is a `<p className="note">` with that sentence, shown when the connections list is empty.

- [ ] **Step 4: Run the tests and the full check**

Expected: PASS, all green.

- [ ] **Step 5: Commit, then tell the push session**

```bash
git add web/src/pages/Connect.tsx tests/web/connect-cards.test.ts
git commit -m "fix(connect): the first screen names the three steps; Detect counts documented operations"
```

SendMessage to "Monarch-brevo-catalog project": the commits from Tasks 1–2, the check results, and that they are ready for the 06:00 gate.

### Task 3: Live · Connect (brief 02.1). The user does the steps; Claude watches and records.

Prerequisite: the sim clone is pulled to the head of Tasks 1–2, and its dev server is restarted.

- [ ] **Step 1:** The user opens the app, checks that the intro shows, and clicks **Detect auth methods**. Expected: the info line from Task 2, then the Brevo row open with its two cards.
- [ ] **Step 2:** The user pastes their key and clicks **Save**. If the IP is blocked: they see the panel, click **Open Authorised IPs ↗**, approve the IP in Brevo, then click **I approved it, save again**. Expected: "Checking…", then the key is saved, with the panel shown at most once more ("Still blocked…"). The first sighting of the live panel goes in the notes, with a screenshot.
- [ ] **Step 3:** The user clicks **Sign in**, logs in in the window that opens, then clicks **I'm signed in**. Expected: step 1 turns ✓ and the row says signed in. If it reads "Session expired" (Review Focus 3), save `curl -s 127.0.0.1:<api>/api/connections` to the notes before changing anything.
- [ ] **Step 4:** Record each step as one row in the notes' step 3 table ("Seen on 12-20"). For each break, write a failing test, fix it, commit, and add a ledger line.

### Task 4: Live · Explore (brief 02.2, 04 Reliability)

- [ ] **Step 1:** Click **Next**. Expected: step 2 opens at the top, unchecked (Task 1).
- [ ] **Step 2:** Open one private row and one capture. Expected: the detail shows the binding and the replays, and the capture headers show `[REDACTED]`.
- [ ] **Step 3:** Click **Run discovery** while signed in. This runs mode `full` and costs no model spend. Expected: the done line from 8675a29, and step 2 turns ✓.
- [ ] **Step 4:** Run `git status` in the sim clone. If `catalog/brevo/catalog.json` changed (finding #11), send the diff summary to its owner, "Desafio proposto e projeto atual", and don't fix it here. Then `git checkout catalog/brevo/catalog.json` in the sim clone.
- [ ] **Step 5:** Record and fix, as in Task 3 Step 4.

### Task 5: Live · Ask the agent (brief 02.3, 03). Costs a few cents (approved).

- [ ] **Step 1:** Click **New chat (fresh agent)** and send *"Create a contact for Eduardo (eduardo@example.com) and add him to the Newsletter list."*. Expected: tool cards with a public binding badge, HTTP 2xx, the verified chip, and the action in **Recent actions**.
- [ ] **Step 2:** Start a new chat and send *"Which private actions can you do that the public API can't? Pick one that is safe and run it."*. Expected: the **private** badge and no UI clicking. Back in step 2, that action's replay count is one higher.
- [ ] **Step 3:** Start a new chat and send *"Delete the contact eduardo@example.com."*. Expected: an approval card. Click **Decline** first: a clear note, and the contact still exists. Ask again and click **Approve**: the contact is deleted, and the note says so.
- [ ] **Step 4:** Record and fix, as in Task 3 Step 4. Step 3 is the cleanup.

### Task 6: Narrow width (Review Focus 4)

- [ ] **Step 1:** Take headless Playwright screenshots of steps 1, 2 (with a detail open) and 3 at 390×844. Save them to `.superpowers/review/2026-12-20-reviewer-sim/` as `10-connect-390`, `11-catalog-390` and `12-chat-390`.
- [ ] **Step 2:** For each, check `document.documentElement.scrollWidth <= 390`. Expected: true. Fix any overflow, then commit. A markup change gets a failing test first. A CSS-only change can't be tested in the node environment, so its proof is the `scrollWidth` check, re-run green, with before and after screenshots.
- [ ] **Step 3:** Update the notes' findings table with the commit for each fix, and change "Still to simulate" to what is left, or "nothing".
