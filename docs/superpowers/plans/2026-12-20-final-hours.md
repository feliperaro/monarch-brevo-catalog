# Final Hours (03:30–13:30) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Get the submission onto GitHub at 06:00, make it public once the user says yes, and let in only work that is green by 13:30. The user's email goes out by 15:00.

**Architecture:** `main` (local, at `2b57c73`) is the submission. `live-evidence` is where new work lands, from this session or the other one ("Desafio proposto e projeto atual"). Nothing reaches `main` except through one gate: review, the suites, the secret scan, the README numbers, and the user's yes. The planned Python + Next rewrite is not part of the submission.

**Tech Stack:** git, `gh`, npm/Vitest, uv/pytest.

**Spec:** `docs/brief/Monarch Take Home Brief LatamCent.pdf` (04 Evaluation, 05 Deliverables, 06 Rules). The state comes from `docs/superpowers/plans/2026-12-20-submission.md` and its ledger.

## Where things stand (03:30)

- Submission plan Tasks 1–6 are complete. On `main`, 346 TS and 240 Py tests pass, typecheck is clean and the secret scan is clean. The README is committed ("Brevo Agent Catalog", quickstart first).
- Nothing is pushed. `origin/main` is `75dd842`, and the repo is private.
- The other session holds two uncommitted plans:
  - `2026-12-20-verify-resource-names.md`: 3 tasks.
    - Task 1 fixes the explorer review findings I1, M2 and M3.
    - Task 2 makes `contactLists.duplicate` verifiable by giving the 4 `contactLists.*` actions the same resource name as their reads. It touches `catalog.json`.
    - Task 3 is a live re-run. It needs Anthropic credit and the user's yes.
  - `2026-12-20-python-backend-next-front.md`: an 11-task rewrite of the server in Python and the UI in Next.js.

## Global Constraints

- Brief 06: "Keep passwords, API keys and session data out of your repository, catalog and examples."
- No push, merge, visibility change or collaborator change without the user's explicit yes for that step.
- The submission freezes at 13:30. Whatever is not on `main` and green by then does not ship.
- Every change to `catalog/` runs `npm run check:secrets` plus a manual account-data pass before commit.
- No Anthropic API spend without the user's yes and a stated cost.
- The other session owns `server/explore/`, `server/discovery/label.ts`, `server/discovery/job.ts`, `catalog/brevo/catalog.json` and `tests/catalog/resources.test.ts` while its plan runs. This session does not edit them.
- The LLM is "the model"; the agent is our code.
- `$W` is this plan's workspace from `sdd-workspace` (git-ignored, under `.superpowers/sdd/`).

## Review Focus

1. **A reviewer clones the public repo with nothing set up.** Expected: Quickstart works as written and the test counts match the README. Pinned in Task 3 Step 3, which runs a cold start from the GitHub URL.
2. **A late commit on `live-evidence` changes test counts or the catalog.** Expected: the README numbers and the "verified" limitation still match. Pinned in the Task 1 gate, Step 3.
3. **The repo goes public with something the earlier audit didn't see** (new commits since it ran). Expected: the scan runs again on exactly what is pushed. Pinned in the Task 1 gate, Step 2.
4. **The rewrite starts in this checkout and leaves the tree half-ported at 13:30.** Expected: `main` is untouched and still runs. Pinned by the Task 5 rule.
5. **A live re-run leaves `mc-test-` lists in the user's account.** Expected: they are deleted, or named in NOTES. Pinned in Task 4 Step 3.

---

### Task 0: `.env.example` names the real button (deferred M9)

**Files:** Modify `.env.example:13-14`.

- [ ] **Step 1:** Replace `The web session still needs "Open login window".` with `Running private actions still needs Sign in on the Connect page.`
- [ ] **Step 2:** Run `npx vitest run` and expect it green. This is a comment in a config file, so no test pins it.
- [ ] **Step 3:** Run `git commit -m "docs: .env.example names the Sign in button"` on `live-evidence`.

### Task 1: The gate (run it each time `live-evidence` is ahead of `main`)

**Interfaces:**
- Consumes: commits on `live-evidence` after `2b57c73`, from either session.
- Produces: `main` fast-forwarded to a commit that passed every step below.

- [ ] **Step 1: List what's new.**
  - Run `git log --oneline main..live-evidence` and `git diff --stat main live-evidence`.
  - Expected: only files from Task 0, or from the plans named above.
  - A file from the rewrite plan (`python/src/agent_action/`, a `next` front) stops the gate. It goes to the user.
- [ ] **Step 2: Verify.**
  - Run `npx vitest run`, `cd python && uv run pytest -q`, `npm run typecheck`, `npm run check:secrets`, and `git log -p main..live-evidence > $W/gate.patch && npm run check:secrets -- $W/gate.patch`.
  - Expected: all green, and 0 vault-value hits.
- [ ] **Step 3: README facts.**
  - Update the README test counts to the Step 2 numbers.
  - If `contactLists.duplicate` now shows `replay.status` `verified` in `catalog.json`, delete the "verified mark" limitation. Its Evidence line becomes "verified by a later read".
  - Commit `docs: README numbers after <short>`.
- [ ] **Step 4: Fresh review.**
  - For any gated range with code, one reviewer (fable) reads the review package.
  - Critical or Important findings get fixed, each with a test RED→GREEN, or go back to their owner.
- [ ] **Step 5: Ask the user, then fast-forward.**
  - Ask: "Fast-forward main to `<sha>`?"
  - On yes, run `git fetch . live-evidence:main`. This avoids a checkout, because the other session shares the tree.

### Task 2: Push at 06:00 (the user's yes)

- [ ] **Step 1:** If `live-evidence` is ahead of `main`, run Task 1 first, or push `main` as it is if the user prefers.
- [ ] **Step 2:** Run `git push origin main`.
- [ ] **Step 3: Check.**
  - `gh api repos/feliperaro/monarch-brevo-catalog/commits/main --jq .sha` must equal `git rev-parse main`.
  - `gh api repos/feliperaro/monarch-brevo-catalog/readme --jq .content | base64 -d | head -1` must print `# Brevo Agent Catalog`.
- [ ] **Step 4:** Leave the other remote branches (`build`, `explorer-docker`, `python-client`) alone. Ask the user whether to delete them before going public: they become readable too.

### Task 3: Public (the user's yes, after Task 2)

- [ ] **Step 1:** Run `gh repo edit feliperaro/monarch-brevo-catalog --visibility public --accept-visibility-change-consequences`.
- [ ] **Step 2: Check access.**
  - `curl -s -o /dev/null -w '%{http_code}' https://github.com/feliperaro/monarch-brevo-catalog` must give `200`.
  - `gh api repos/feliperaro/monarch-brevo-catalog/collaborators --jq 'length'` must give `1`.
- [ ] **Step 3: Cold start from GitHub.**
  - In the job tmp dir, run `git clone https://github.com/feliperaro/monarch-brevo-catalog`, then `npm install && npm run setup && npx vitest run && (cd python && uv run pytest -q)`, with no credentials in the environment.
  - Expected: the counts match the README.
  - Delete the clone afterwards.

### Task 4: Optional live evidence (needs Anthropic credit and the user's yes; cutoff 11:00)

- [ ] **Step 1: Ask.**
  - Name the cost: about $0.05–0.10 for the duplicate re-run (other session, verify-resource-names Task 3), plus about $0.05 for the 5 writes that never ran.
  - The user tops up the credit, then says yes.
- [ ] **Step 2: Run.** The owner session runs it. This session runs only `npm run replay:suite -- --product brevo --writes --binding private --actions contacts.countMatching,contacts.query,contacts.updateList,segments.count,contacts.createList`, and only if the user asks.
- [ ] **Step 3: Clean up.** Delete every `mc-test-` list. Each delete is approved by the user in the web chat. Then a private read must show none left. Anything that remains goes in NOTES with its id.
- [ ] **Step 4:** Check secrets and do the manual pass. Then commit to `live-evidence`, run Task 1, then Task 2 Step 2–3 again.

### Task 5: The rewrite stays off the submission

- [ ] **Step 1:** The user decides when `2026-12-20-python-backend-next-front.md` starts.
  - Recommended: after the email, or before it only in its own worktree on branch `python-backend`, cut from `main`.
  - It never fast-forwards `main` before 15:00.
- [ ] **Step 2:** If it starts before 15:00, the README and NOTES on `main` are not changed to describe it.

### Task 6: Freeze and hand over (13:30)

- [ ] **Step 1:** If `live-evidence` is ahead of `main` and green, run Task 1 once more and push. Otherwise push nothing.
- [ ] **Step 2:** Give the user the final report:
  - the repo link, `main`'s sha and the test counts;
  - the "Rulings I made" and "Deferred minors" lists from both ledgers (`2026-12-19-private-session`, `2026-12-20-submission`).
- [ ] **Step 3:** Once the user has read them, delete those two workspaces under `.superpowers/sdd/`. Leave the other session's workspaces alone, and keep `stash@{0}`.
- [ ] **Step 4:** The user writes and sends the email.

## Timeline (-03)

| When | What | Who |
|---|---|---|
| 03:30–06:00 | Task 0; the other session may land verify-resource-names Tasks 1–2; Task 1 gate on them | this session, the other session |
| 06:00 | Task 2 push | user's yes |
| after push | Task 3 public + cold start from GitHub | user's yes |
| until 11:00 | Task 4 (optional, credit) | user's yes |
| 11:00–13:30 | Task 1 gate + push for anything late; README numbers | user's yes per push |
| 13:30 | Task 6 freeze and report | this session |
| 13:30–15:00 | email | the user alone |
