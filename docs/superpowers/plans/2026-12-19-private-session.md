# Private actions that survive: diagnose, fix, prove (brief 03) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Find out why the saved Brevo session dies, fix it, then have a fresh agent in a new chat run a private action as plain HTTP and verify it (brief 03), with private replays for brief 04.

**Architecture:** First a user-gated experiment (`$CLAUDE_JOB_DIR/tmp/decide.mts`) tells the three causes apart. Its result picks the fix: Task 2 (send the browser's identity and keep the cookie Brevo rotates) or Task 3 (send private calls through the signed-in browser's own HTTP client, `context.request`, which is HTTP and not UI automation). Tasks 4–5 are the proof and the replays; Task 6 is the honest fallback if nothing keeps a session alive.

**Tech Stack:** TypeScript (Hono server, `server/exec/executor.ts`, `server/connect/session.ts`), Playwright, Vitest.

**Spec:** the brief (`docs/brief/Monarch Take Home Brief LatamCent.pdf`, sections 03 and 04) and `docs/superpowers/specs/2026-12-19-brief-compliance-design.md` (this plan replaces its Task 2–3).

## Facts this plan starts from (measured 2026-12-19)

- Brevo's internal hosts accept only the session cookie: with a dead cookie they answer `403 {"error":"auth_required"}` (Brevo's own JSON, not a Cloudflare page); without one, `auth cookie not found`.
- A 403 response carries `Set-Cookie: auth=…`: Brevo writes the `auth` cookie on responses. The executor never reads `Set-Cookie`, so it always resends the snapshot taken at sign-in.
- The executor sends no browser identity: the private header recipe is `accept`, `content-type`, `origin`, `referer`; `user-agent` defaults to Node's. Every capture had `user-agent` and `sec-ch-ua`.
- The saved session was refused 10 s after "I'm signed in", on the first Node call, with the liveness probe off.

## Global Constraints

- Brief 03: "execute at least one private action programmatically, without clicking through or automating the Brevo UI. Show how you verified the result."
- Brief 06: "Keep passwords, API keys and session data out of your repository, catalog and examples." Cookies, rotated ones included, live only in `data/vault.enc`.
- The user signs in themselves; no credential passes through chat. Test data uses `mc-test-` and `@example.com`.
- Any run that calls the model is costed and approved in chat first (Opus 5.5: $4/M input, $20/M output).
- The `SESSION_PROBE_OFF_TEMP` lines in `server/app.ts` and `server/index.ts` are removed in Task 4 and never committed.
- Nothing is pushed, merged or made public by this plan.

## Review Focus

- A `Set-Cookie` with `Max-Age=0` or a past `Expires` must remove that cookie from the saved state, not save an empty value.
- A `Set-Cookie` for another domain (`Domain=.bzr.openai.com`) never replaces a Brevo cookie with the same name.
- Two private calls at once: the later write-back wins and neither throws; the vault file is never left half-written.
- After a server restart the live browser is gone: private calls fall back to the vault snapshot and, if Brevo refuses it, say `SESSION_EXPIRED` with "sign in again" (no crash, no hang).
- A rotated cookie value must be a known secret for `check:secrets` and replay redaction (it is in the vault before any replay file is written).

---

### Task 1: Tell the causes apart (user-gated)

**Files:**
- Use: `$CLAUDE_JOB_DIR/tmp/decide.mts` (scratch, not committed)
- Modify: `NOTES.md` (section "Last day (2026-12-19 evening)")

- [ ] **Step 1:** Ask the user to have the login window in front of them, then run `npx tsx $CLAUDE_JOB_DIR/tmp/decide.mts > $CLAUDE_JOB_DIR/tmp/decide.log` in the background. It opens login.brevo.com, waits up to 15 min for an app.brevo.com page, then runs GET reads of `contacts-api-v2.brevo.com/lists/get-lists` and prints only status codes:
  `A` in-page fetch · `B` `context.request` (+ "rotates auth cookie: true/false") · `C2` Node with cookies + the browser's user-agent and sec-fetch headers · `C` bare Node with cookies · `D` new browser context from the saved state · `A` again after each, and `E` after 60 s.
- [ ] **Step 2:** Read the log and pick the branch. Expected: one row matches.

| Result | Cause | Next |
|---|---|---|
| A, B, C2 = 200; C = 403 and A after C = 403 | Brevo revokes on a non-browser identity | Task 2 (identity part), then 4 |
| B shows rotation; C2 200 now, 403 at E | Rotation, snapshot goes stale | Task 2 (both parts), then 4 |
| A, B = 200; C2, C, D = 403; A stays 200 | Session usable only inside the signed-in browser | Task 3, then 4 |
| A = 403 at the first read | Session killed by something outside our calls | Task 6 |

- [ ] **Step 3:** Write the status timeline (codes and seconds only) and the branch taken into NOTES.md. Commit `docs(notes): what kills the saved Brevo session (measured)`.

### Task 2: Send the browser's identity and keep rotated cookies

**Files:**
- Modify: `server/connect/session.ts` (`refs`, `finishLogin`), `server/exec/executor.ts` (`buildRequest`, `executeAction`)
- Create: `server/connect/cookieJar.ts`
- Test: `tests/connect/cookieJar.test.ts`, `tests/exec/executor.test.ts`

**Interfaces:**
- Produces: `refs.userAgent(product) => "<product>:userAgent"`; `applySetCookies(ss: StorageState, setCookies: string[], url: string, now?: number): { state: StorageState; changed: boolean }`.

- [ ] **Step 1: Write the failing tests** (`cookieJar.test.ts`)
  - `applySetCookies` with `["auth=NEW; Domain=.brevo.com; Path=/; HttpOnly; Secure"]` on a state holding `auth=OLD@.brevo.com`, url `https://contacts-api-v2.brevo.com/x` → that cookie's value is `NEW`, `changed: true`, other cookies untouched.
  - `"auth=; Max-Age=0; Domain=.brevo.com"` → `auth@.brevo.com` removed.
  - `"auth=X; Domain=.bzr.openai.com"` from a brevo.com url → ignored (`changed: false`): a host may only set cookies for its own domain.
  - A host-only cookie (`"userTimeZone=UTC; Path=/"` from `https://app.brevo.com/`) → stored with `domain: "app.brevo.com"`.
- [ ] **Step 2: Write the failing executor tests**
  - "a private call sends the browser user-agent saved at sign-in": vault holds `brevo:userAgent = "Mozilla/5.0 test"` → the request's `user-agent` is that value, and it also sends `sec-fetch-site: same-site`, `sec-fetch-mode: cors`, `sec-fetch-dest: empty`.
  - "a rotated auth cookie is saved and used on the next call": fetch mock answers 200 with `set-cookie: auth=NEW…` → vault storageState now has `auth=NEW`; the second call's `cookie` header contains `auth=NEW` and not `auth=OLD`.
- [ ] **Step 3: Run** `npx vitest run tests/connect/cookieJar.test.ts tests/exec/executor.test.ts`. Expected: FAIL (`applySetCookies` missing; user-agent is Node's).
- [ ] **Step 4: Implement.** `finishLogin` stores `await page.evaluate(() => navigator.userAgent)` under `refs.userAgent`. `buildRequest` sets `user-agent` and the three sec-fetch headers for session bindings when a user-agent is stored. `executeAction`, for session bindings, runs `applySetCookies(state, res.headers.getSetCookie(), url)` and, if `changed`, `await deps.vault.set(b.auth.ref, JSON.stringify(state))` before building the replay record.
- [ ] **Step 5: Run** `npx vitest run && npm run typecheck`. Expected: all pass.
- [ ] **Step 6: Live check (user signs in once):** Forget → Sign in → I'm signed in; within 10 s and again after 2 min run `npx tsx $CLAUDE_JOB_DIR/tmp/nodefirst.mts`. Expected: `node 200` both times.
- [ ] **Step 7: Commit** `fix(exec): private calls send the browser's identity and keep the cookies Brevo rotates`.

### Task 3: Private calls through the signed-in browser (only if Task 1 chose it)

**Files:**
- Modify: `server/connect/session.ts` (keep the context after `finishLogin`), `server/exec/executor.ts` (`deps.sessionFetch`), `server/app.ts` (wire it), `web/src/pages/Connect.tsx` (one line on the card)
- Test: `tests/exec/executor.test.ts`, `tests/connect/session.test.ts`

**Interfaces:**
- Produces: `liveSessionFetch(product: string): ((url: string, init: RequestInit) => Promise<Response>) | undefined` in `session.ts`; `executeAction` deps gain `sessionFetch?`.

- [ ] **Step 1: Write the failing tests**
  - executor: with `sessionFetch` given, a private binding calls it (not `deps.fetch`) with the same URL, method, headers minus `cookie`, and body; a public binding still uses `deps.fetch`.
  - session: after `finishLogin` with a fake browser, `liveSessionFetch("brevo")` is defined and the browser was not closed; after `cancelLogin`/"Forget" it is `undefined`.
  - Review Focus: with no live context (restart), a private 403 still yields `SESSION_EXPIRED`.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement.** `finishLogin` saves the state as today, then keeps `{browser, context}` in a `live` map and minimizes nothing (the window stays; Connect's card says "Keep the Brevo window open: private actions run through it."). `liveSessionFetch` wraps `context.request.fetch(url, { method, headers, data })` into a `Response`. `app.ts` passes `sessionFetch: liveSessionFetch(product)` to every `executeAction`. Forget closes the live browser.
- [ ] **Step 4: Run** `npx vitest run && npm run typecheck && npm run build`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(exec): run private actions as HTTP through the signed-in browser's own client`.

### Task 4: Brief 03 proof: a fresh agent runs a private action

**Files:**
- Modify: `server/app.ts`, `server/index.ts` (remove the `SESSION_PROBE_OFF_TEMP` lines), `NOTES.md`, `README.md` ("Proving it end to end")
- Evidence: `catalog/brevo/replays/<id>.json` (written by the app)

- [ ] **Step 1:** Remove both temp lines; run `npx vitest run`. Expected: all pass; `git diff server/` shows only those two lines gone.
- [ ] **Step 2 (user):** Forget → Sign in → I'm signed in on Connect. Expected: the session card shows signed in after its check.
- [ ] **Step 3 (cost yes first, about $0.50):** In step 3 click **New chat (fresh agent)** and send: "Duplicate my Newsletter list as mc-test-private-proof, then show me it exists." Expected: a tool card with `binding: "private"` for `contactLists.duplicate`, then a read showing `mc-test-private-proof`, and the green "verified" chip.
- [ ] **Step 4:** The user confirms the list in Brevo's own Lists page. Then the same chat deletes `mc-test-private-proof` (the user approves the delete in the chat).
- [ ] **Step 5:** `npm run check:secrets` and a manual pass of the new replay file for account data. Expected: clean, no real names or emails.
- [ ] **Step 6:** NOTES.md and README get "Brief 03 proof": action, chat id, replay file, the verifying read, the Brevo UI check. Commit `docs: brief 03 proof, a fresh agent duplicates a list through Brevo's internal API`.

### Task 5: Private replays for brief 04 (cost yes first)

- [ ] **Step 1:** State the cost: 26 private + 6 both actions, one fresh chat each, about 25k input / 2k output tokens per chat ≈ $0.14 each ≈ $4.50. Wait for the yes.
- [ ] **Step 2:** `npm run replay:suite -- --product brevo --visibility private` (reads only, enforced). Expected: `catalog/brevo/REPLAY_REPORT.md` lists each action as repeated / failed with links.
- [ ] **Step 3:** Same with `--visibility both`. Then, with a second yes, `--writes` for the write actions that create `mc-test-` data.
- [ ] **Step 4:** `npm run check:secrets` + manual pass; revert `generatedAt`-only changes; commit `evidence: private and both replays by fresh agents`.

### Task 6: If no fix keeps a session alive

- [ ] **Step 1:** README "Known gaps" gets the measured timeline from Task 1 and what was tried (identity headers, cookie write-back, live browser), with the exact Brevo answers.
- [ ] **Step 2:** NOTES.md records it; the catalog still ships every private action with its redacted capture. Commit `docs: why private replays could not be repeated (measured)`.

---

After this plan: the remaining items of `2026-12-19-brief-compliance.md` (README `stash@{0}` question, cold run from the README, final whole-branch review, submission steps, each with a yes).
