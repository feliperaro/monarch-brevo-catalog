# Submission (last 12 hours) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the take-home by 2026-12-20 15:00 (-03): fix the two problems a reviewer would hit on Connect, write the README the brief asks for, prove a cold start works from it, check the repo is safe to make public, and publish once the user says yes.

**Architecture:** No new features. One small code task (TS + Python twins), then docs and checks on branch `live-evidence`. Integration (merge, push, public) runs last. The user approves each part of it.

**Tech Stack:** TypeScript (Hono, React, Vitest), Python (uv, pytest), git, `gh`.

**Spec:** `docs/brief/Monarch Take Home Brief LatamCent.pdf` (sections 04 Evaluation, 05 Deliverables, 06 Rules). Findings come from `.superpowers/sdd/2026-12-19-private-session/final-review.md` (M1, M5, M6). Rulings come from that plan's ledger.

## Global Constraints

- Brief 06: "Keep passwords, API keys and session data out of your repository, catalog and examples."
- Brief 06: "If anything is unclear, ask your recruiter or document a reasonable assumption."
- The user writes the submission email alone, without AI. NOTES.md holds facts only.
- No push, merge, visibility change or collaborator change without the user's explicit yes for that step.
- `stash@{0}` ("user README rewrite") is never dropped. The user's sentences are not rewritten; only facts are corrected.
- Every commit that touches `catalog/` runs `npm run check:secrets` and a manual account-data pass first.
- No Anthropic API spend without the user's yes and a stated cost.
- Test data uses `mc-test-` names and `@example.com` addresses.
- Code, commits and repo docs are in English. This plan is committed and goes public, so it holds no personal data.
- `$W` is this plan's workspace, printed by `sdd-workspace` (git-ignored scratch under `.superpowers/sdd/`).
- Hard stop: whatever is green at 13:30 ships. Task 7 starts no later than 13:30, which leaves the user 90 minutes for the email.

## Review Focus

1. **A reviewer's Brevo account has IP blocking on** (it is on by default). Connect must show the real address or no address, never a word. Pinned in Task 1.
2. **A clone with no `.env`, no `data/` and no Anthropic credentials.** Setup and start must work, and the chat must say how to configure the model. Pinned in Task 4.
3. **Node 22 instead of 24** (this machine runs 22.22.1). The README must state the version that actually works. Pinned in Task 4.
4. **Git history once the repo is public.** Every commit on every pushed branch becomes readable, not only the tree. Pinned in Task 3.
5. **A README number that no longer matches the code** (tests, actions, replays). Pinned in Task 2: each number is re-read from a command, never copied.

---

### Task 1: Connect copy a reviewer will see (M6 IP regex, M1 expired text)

**Files:**
- Modify: `server/exec/executor.ts:221-228` (`authError`); add `blockedIp` here
- Modify: `server/connect/liveness.ts:52-56` (re-export `blockedIp` from the executor; remove the local copy)
- Modify: `python/src/brevo_catalog/execute.py:150-158` (`auth_message`)
- Modify: `web/src/signIn.ts`, `web/src/pages/Connect.tsx:178`
- Test: `tests/exec/executor.test.ts`, `tests/web/sign-in.test.ts`, `python/tests/test_execute.py`

**Interfaces:**
- Produces: `blockedIp(message: string): string | undefined` exported from `server/exec/executor.ts`. Its body is the stricter pattern that today lives in `liveness.ts`. `liveness.ts` keeps exporting the same name (`export { blockedIp } from "../exec/executor"`), so `tests/connect/liveness.test.ts` passes unchanged.
- Produces: `EXPIRED_SESSION_HELP: string` exported from `web/src/signIn.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/exec/executor.test.ts
test("words after 'unrecognised IP' are never read as an address", () => {
  expect(blockedIp("unrecognised IP address. Add it at https://app.brevo.com/security/authorised_ips.")).toBeUndefined();
  expect(blockedIp("unrecognized IP detected")).toBeUndefined();
  const e = authError(401, "unrecognised IP address. Add it at https://app.brevo.com/security/authorised_ips.");
  expect(e.details).toBeUndefined();
  expect(e.message).toMatch(/^Blocked: unrecognised IP address\./);
  expect(e.message).toContain("at https://app.brevo.com/security/authorised_ips (or turn IP blocking off there)");
});
test("an unrecognised-IP refusal with no address after it is still the plain instruction", () => {
  expect(authError(401, "Access refused: unrecognised IP.").message).toMatch(/^Blocked: unrecognised IP address\./);
});

// tests/web/sign-in.test.ts
test("the expired-session help names only steps the card has", () => {
  expect(EXPIRED_SESSION_HELP).toBe("Brevo rejected the saved session. Click Forget, then sign in here again.");
});
```

```python
# python/tests/test_execute.py
def test_auth_message_unrecognised_ip_without_an_address_is_still_the_plain_instruction():
    from brevo_catalog.execute import auth_message
    assert auth_message(401, "Access refused: unrecognised IP.").startswith("Blocked: unrecognised IP address.")
```

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/exec/executor.test.ts tests/web/sign-in.test.ts` and `cd python && uv run pytest -q tests/test_execute.py`
Expected: FAIL. `blockedIp` is not exported from the executor; `authError` returns ip `add`, or the "rejected" text; `EXPIRED_SESSION_HELP` is undefined; Python returns "The API key was rejected".

- [ ] **Step 3: Implement**

`authError` and `auth_message` decide "IP block" by the text `/unrecogni[sz]ed IP/i` alone. The address is optional, read by `blockedIp` (Python: the same regex inline, since it only returns the message). `details: { ip }` is set only when an address was read. `Connect.tsx:178` renders `⚠ {st.label}. {EXPIRED_SESSION_HELP}`.

- [ ] **Step 4: Run the full suites**

Run: `npx vitest run > $W/t1.log 2>&1; tail -5 $W/t1.log`, `cd python && uv run pytest -q | tail -2`, `npm run typecheck`
Expected: all pass (≥ 336 TS, ≥ 240 Py), typecheck exit 0.

- [ ] **Step 5: Commit**

```bash
git add server/exec/executor.ts server/connect/liveness.ts python/src/brevo_catalog/execute.py web/src/signIn.ts web/src/pages/Connect.tsx tests/exec/executor.test.ts tests/web/sign-in.test.ts python/tests/test_execute.py
git commit -m "fix: an IP-block message never shows a word as the address; expired-session help drops the other-tabs advice"
```

### Task 2: README on the user's text (brief 05)

**Files:**
- Modify: `README.md` (start from `git show 'stash@{0}':README.md`; the stash stays)
- Create: `.env.example` lines only if Task 4 shows one is missing or wrong

**Interfaces:**
- Consumes: Task 1 committed (so test counts are final); NOTES.md for the evidence facts.
- Produces: README section names that Task 4 follows literally: `Requirements`, `Install and run`, `Configure the model`, `Use the app`, `Evidence`, `Python client`, `Docker`, `Development checks`, `Assumptions`, `Current limitations`.

- [ ] **Step 1: Draft.** Write `$W/README.draft.md` from the stash text. Keep every user sentence and the section order. Change only facts that are wrong today, and append the missing sections. Facts to fix:
  - Brevo counts: 371 actions = 339 public · 26 private · 6 both. Re-read with `node -e` over `catalog/brevo/catalog.json`.
  - "How it works" steps 2–3: discovery reads the public spec and the app's public JavaScript without a login. Private actions ship in the catalog from a recording, and signing in is only needed to run them.
  - Test counts come from the Task 1 run.
  - Node version: the one Task 4 proves.
  - Remove any mention of users and roles, deploy, AWS or web-session recording in the UI.
- [ ] **Step 2: Append the sections the brief asks for, facts only, each a few lines:**
  - **Configure the model:** `MODEL=` (default `claude-opus-5-5`); `ant auth login   # or set ANTHROPIC_API_KEY in .env`.
  - **Evidence:** brief 03 proof (chat `ae0cb8e1`, `contactLists.duplicate` 201, replay `40ada0c7…`, checked in Brevo's Lists page); `catalog/brevo/REPLAY_REPORT.md` (25/28 private and both reads repeated by fresh agents); `REPLAY_REPORT-writes.md`; `captures/`.
  - **Python client:** `npm run py -- …`.
  - **Docker:** keep the paragraph only if Task 4 proves it.
  - **Assumptions:** "sign in" means the reviewer's own Brevo account; the app runs locally; private calls send the browser's identity.
  - **Current limitations:** the verified chip misses cross-resource reads; 3 POST reads and 5 writes were not replayed; a 403 reads as an expired session; deferred minors M2, M4, M7–M10.
- [ ] **Step 3: Gate. Show the user the diff against the stash text** (`diff -u $W/README.stash.md $W/README.draft.md`). Ask about the title: the stash says "Monarch Agent Catalog", and branding rules say not to use the Monarch name. Wait for their yes. Apply their edits verbatim.
- [ ] **Step 4: Commit**

```bash
git add README.md && git commit -m "docs: README for reviewers (launch, model, tests, evidence, assumptions, gaps)"
```

### Task 3: Safe to go public (tree and full history)

**Files:**
- Modify: whatever a finding points to (none expected)
- Report: `$W/public-audit.md` (not committed)

- [ ] **Step 1: Check that no forbidden path was ever committed.** Run `git log --all --name-only --format= | sort -u | grep -E '^(\.env$|data/|.*\.vault|.*storageState)'`
  Expected: no output.
- [ ] **Step 2: Scan the tree with the vault's real values.** Run `npm run check:secrets -- catalog docs server web python/src python/tests scripts tests README.md NOTES.md`
  Expected: exit 0.
- [ ] **Step 3: Scan every pushed and local commit.** Run `git log -p --all > $W/history.patch && npm run check:secrets -- $W/history.patch`
  Expected: exit 0. Any hit is a stop: report it to the user. History rewrite on a remote is their call.
- [ ] **Step 4: Check account data the scanner can't know.** Run `grep -c` over `$W/history.patch` for the `TEST_EMAIL` value (read from `.env` into a shell variable, never printed), the Brevo account id and the account's real list names. Run `git log --all --format='%ae' | sort -u`; author emails become public, so tell the user which.
  Expected: 0 hits, except the author email, which goes to the user as a fact.
- [ ] **Step 5: Record the result.** Write the commands and their results to `$W/public-audit.md`. No commit, unless a fix was made.

### Task 4: Cold run from the README

**Files:**
- Modify: `README.md`, and code only if a step is broken (TDD then applies)

- [ ] **Step 1: Clone and run with nothing local.** Run `git clone -b live-evidence /home/raroque/dev/monarch-brevo-catalog $W/cold && cd $W/cold`. Then run, word for word, every command under README `Requirements` → `Install and run`. There is no `.env`, no `data/` and no Anthropic credentials in the environment (`env -u ANTHROPIC_API_KEY`).
  Expected: install and setup exit 0; `.env` is created with `APP_SECRET`.
- [ ] **Step 2: Development checks.** Run each command under `Development checks`.
  Expected: they pass with the same counts the README states.
- [ ] **Step 3: Start and look.** Start the app per the README (background, task id noted). Then:
  - `curl -s 127.0.0.1:5174/api/connections` gives JSON with Brevo;
  - the UI at `127.0.0.1:5173` loads Connect, the catalog page and the chat;
  - the chat without model credentials shows the configure-the-model text the README names.
  Expected: all three hold. Stop only the process started here, by its id.
- [ ] **Step 4: Fix and retest.** For every step that failed, fix the README (or the code, test first) in the main checkout. Repeat the failed step in a fresh clone.
- [ ] **Step 5: Clean up and commit.** `rm -rf $W/cold` (scratch made by this task). Then commit:

```bash
git add README.md && git commit -m "docs: README steps checked by a cold run"
```

### Task 5: NOTES.md facts for the user's email

**Files:**
- Modify: `NOTES.md` (sections "Verified so far" and "Not yet done")

- [ ] **Step 1: Update "Verified so far".** Use the Task 1 suite counts (stamped 2026-12-20) and the cold-run result.
- [ ] **Step 2: Update "Not yet done".** Tick each item done, with its evidence: runId `ae0cb8e1`, replay `40ada0c7…`, `REPLAY_REPORT.md`. Mark what did not run and why. The Eduardo prompt and the Python live runs: check NOTES and the replays before claiming either.
- [ ] **Step 3: Add a "Final review" fact.** C0/I3/M12; fixed in `2778843` plus Task 1; deferred minors listed. Facts only, no prose for the email.
- [ ] **Step 4: Commit**

```bash
git add NOTES.md && git commit -m "docs(notes): final facts for the write-up"
```

### Task 6: Final check of this plan's diff

- [ ] **Step 1: Review the diff.** Build the review package for `2778843..HEAD` and dispatch one fresh reviewer (`superpowers:requesting-code-review` template) with this plan, the brief, and the Review Focus above.
- [ ] **Step 2: Fix and record.** Critical/Important get one fix pass, each with a test RED→GREEN. Minors go to the ledger as deferred.

### Task 7: Integrate and publish (each step needs the user's yes)

- [ ] **Step 1: Green suite.** Run `npx vitest run`, `uv run pytest -q` and `npm run typecheck` on `live-evidence`.
  Expected: green.
- [ ] **Step 2: Ask:** merge `live-evidence` into `main` locally? On yes: `git checkout main && git merge --no-ff live-evidence`, then the suites again on `main`.
- [ ] **Step 3: Ask:** push `main` to origin? On yes: `git push origin main`. Do not push or delete the other branches unless the user asks. `golden-shape` and `guard-brevo-shapes` stay local.
- [ ] **Step 4: Ask:** make the repo public? On yes: `gh repo edit feliperaro/monarch-brevo-catalog --visibility public --accept-visibility-change-consequences`. Then check:
  - `curl -s -o /dev/null -w '%{http_code}' https://github.com/feliperaro/monarch-brevo-catalog` gives `200` without auth;
  - `gh api repos/feliperaro/monarch-brevo-catalog/collaborators --jq 'length'` gives `1` (the owner only).
- [ ] **Step 5: Clean up.** Delete `.superpowers/sdd/2026-12-19-private-session/` and this plan's workspace, once the user has read the rulings. Hand over the repo link. The user writes and sends the email.

### Optional (only if the user adds Anthropic credit and says yes): the 5 writes that never ran

- [ ] Run `npm run replay:suite -- --product brevo --writes --binding private --actions <the 5 ids from REPLAY_REPORT-writes.md>`. Cost is about $0.05.
- [ ] Clean up the `mc-test-` data: each delete is approved by the user.
- [ ] Run `npm run check:secrets` plus the manual pass, then commit the report. Must finish before Task 7 Step 2.

## Timeline (-03)

| When | What | Needs the user |
|---|---|---|
| 03:00–04:00 | Task 1 | no |
| 04:00–05:30 | Task 3, Task 2 draft, Task 4 on the draft | no |
| 05:30–06:00 | Task 5, Task 6 | no |
| on waking | README diff and title (Task 2 Step 3); any audit finding; optional credit | yes |
| by 13:30 | Task 7: merge → push → public | yes, per step |
| 13:30–15:00 | the user writes and sends the email | the user alone |

## Rulings carried into this plan

- M12 (the step 2 hint) is not fixed. `grep` shows no component renders `StepMark.hint`, so a reviewer never sees it. Cost if wrong: none visible.
- M1 is fixed in its copy only. Offering "Sign in again" on an expired session would seed a revoked cookie into the login window, and the final review declined to judge whether Brevo accepts that. Cost if wrong: the reviewer passes the device check again after an expiry.
- M11 (the browser user-agent in replays) stays. The value is a generic Chrome-on-Linux string, the same for every such machine, and it is the evidence of what was sent. Cost if wrong: a reader learns the developer used Linux.
- M2, M4, M7–M10 stay deferred and are listed under the README's "Current limitations".
