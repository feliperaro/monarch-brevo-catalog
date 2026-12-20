# Verified Private Writes and Explorer Review Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A private write (the brief 03 proof, `contactLists.duplicate`) gets verified by a later read in the same chat. Also fixes the 3 review findings on the explorer's own loop (commit 3fa63b4).

**Architecture:**
- `verificationEvidence` (`server/agent/verify.ts:90`) accepts a read only when its `resource` equals the write's.
  - The 4 `contactLists.*` actions were labelled `contactLists`.
  - Every read the agent used was labelled `contacts`, which is the public API's first path segment (`/contacts/lists`).
  - So both live duplicates (chats `ae0cb8e1` and `97c2b1ec`) recorded `verified: false`.
- We keep the same-resource rule, because it stops "contact 3" and "list 3" from matching. We fix the names instead:
  - the labeller reuses the public candidate's resource;
  - a re-discovered endpoint keeps its catalogued resource;
  - the committed catalog is corrected.
- One new live run by a fresh agent then records the proof. Past runs cannot be re-verified: committed replays store only the shape of each answer (`{"id":"<integer>"}`), on purpose.

**Tech Stack:** TypeScript, Vitest, zod, the Anthropic SDK (`messages.create`, `messages.parse`).

**Spec:** this conversation's root-cause finding, reproduced by a throwaway test:
- `verificationEvidence({resource:"contactLists",verb:"create",params:{listName:"mc-test-private-proof",…},responseBody:{id:9}}, {resource:"contacts",body:{lists:[{id:9,name:"mc-test-private-proof"}]},…})` → `null`.
- The same call with the read's resource `contactLists` → `"mc-test-private-proof"`.

The reviewer findings are in `.superpowers/sdd/2026-12-20-submission/final-review.md` (I1, I2, M2, M3).

## Global Constraints

- **README.md:** owned by the other session until its Task 2 lands. Do not edit it. Send wording changes to that session.
- **Shared checkout:** commit each task on its own on `live-evidence`, and run `git log -3` first. The other session commits in the same checkout.
- **Catalog commits:** run `npm run check:secrets` before every commit that touches `catalog/`, and it must pass. Then do a manual account-data pass over the diff (no real emails, names or account ids).
- **Submission cutoff:** the merge into main, the push and the public flip start by 13:30 at the latest. Anything not committed and green by then is left out. If Task 2 lands, send the other session a replacement for its README "Current limitations" line "a write checked through a related read stays unverified".
- **Test data:**
  - names start with exactly `mc-test-`;
  - test emails end in `@example.com`;
  - the only send target is `TEST_EMAIL`, once.
- **Spending:**
  - Before any step that spends money, say the expected cost and get a yes. `claude-opus-5-5` costs $4 per million input tokens and $20 per million output tokens.
  - The Anthropic API currently answers "credit balance is too low". Task 3 waits for the user to top up.
- **NOTES.md:** facts only. The submission email is the user's alone.
- **Wording:** say "the model" for the LLM, never "Claude". Product names stay exact (Claude Console, the Bedrock model id).
- **Python parity:** `python/src/brevo_catalog/verify.py:114` uses the same resource rule. Fix the data, not the rule, so no Python code changes. `cd python && uv run --frozen pytest -q` must still pass.
- **Freeze:** code freeze is 2026-12-20 11:00 -03:00. Tasks 1 and 2 must land before it.

## Review Focus

1. **A private write whose resource no read action shares** can never be verified. Every create, update or delete reachable through a private binding needs a read of the same resource in the catalog. Pinned in Task 2, test `every private-binding write has a read action of the same resource`.
2. **Re-discovery reverts the corrected resource.** An endpoint seen before keeps its action id (`job.ts:165`), but its resource comes from the new label. A later discovery would put `contactLists` back. Pinned in Task 2, test `re-discovering an endpoint keeps its catalogued resource`.
3. **Search ranking for the proof prompt changes** when `resource` changes, because `resource` is a MiniSearch field (`server/catalog/search.ts:22`). "duplicate a list" must still find `contactLists.duplicate` first. Pinned in Task 2, test `searching "duplicate a list" still finds contactLists.duplicate first`.
4. **A mostly cached exploration overspends its budget.** With `cache_control`, most input arrives as `cache_read_input_tokens` and `cache_creation_input_tokens`, so the 1.5M token stop and the 1.3x hard stop fire late or never. Pinned in Task 1, test `cache reads and cache writes count toward the token budget`.
5. **Cancel pressed while the model is thinking** must not run that reply's clicks and fills. Pinned in Task 1, test `cancel during the model call runs none of that reply's tools`.

---

### Task 1: Explorer loop review fixes (I1, M2, M3)

**Files:**
- Modify: `server/explore/agent.ts:155-185` (the `runExplorer` loop)
- Test: `tests/explore/agent.test.ts`

**Interfaces:**
- Consumes: the existing `fakeClient(script)`, `msg({usage, content, stop})`, `use(id, name, input)`, `opts`, `budget` and `fakeLaunch` helpers in `tests/explore/agent.test.ts`.
- Produces:
  - `ExploreResult.usage.input` now means `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`, and `ExploreResult` keeps its shape.
  - `job.ts:319` needs no change; its count becomes correct.

- [ ] **Step 1: Write the failing tests**

```ts
test("cache reads and cache writes count toward the token budget", async () => {
  const { client } = fakeClient([
    msg({ usage: { input_tokens: 10, cache_read_input_tokens: 800_000, cache_creation_input_tokens: 100_000, output_tokens: 1000 }, content: [use("t1", "snapshot")] }),
    msg({ usage: { input_tokens: 10, cache_read_input_tokens: 800_000, cache_creation_input_tokens: 0, output_tokens: 1000 }, content: [use("t2", "snapshot")] }),
    msg(),
  ]);
  const r = await runExplorer({ ...opts, budget: { maxSteps: 120, maxTokens: 1_500_000 } }, { client, launch: fakeLaunch, onStep: () => {} });
  expect(r.stopped).toBe("tokens");
  expect(r.usage).toEqual({ input: 1_700_020, output: 2000 });
});

test("cancel during the model call runs none of that reply's tools", async () => {
  const ac = new AbortController();
  let clicks = 0;
  const launch = (async () => ({ ...fakeBrowser(), click: async () => { clicks++; return "now at x"; } })) as any;
  const client = { beta: { messages: { create: async () => { ac.abort(); return msg({ content: [use("t1", "click", { n: 1 }), use("t2", "click", { n: 2 })] }); } } }, messages: { parse: async () => { throw new Error("unused"); } } } as unknown as LlmClient;
  const r = await runExplorer({ ...opts, signal: ac.signal, budget }, { client, launch, onStep: () => {} });
  expect(r.stopped).toBe("cancelled");
  expect(clicks).toBe(0);
});

test("a reply cut off at the token limit ends the run and says so in the step log", async () => {
  const { client } = fakeClient([msg({ stop: "max_tokens", content: [{ type: "text", text: "partial" }] })]);
  const steps: string[] = [];
  const r = await runExplorer({ ...opts, budget }, { client, launch: fakeLaunch, onStep: (m) => steps.push(m) });
  expect(r.stopped).toBe("finished");
  expect(steps).toContain("The model's reply hit the token limit; exploration ended.");
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/explore/agent.test.ts`
Expected:
- the cache test fails (`stopped` is `"finished"`, `usage.input` is 20);
- the cancel test fails (`clicks` is 2);
- the max_tokens test fails (the step message is missing).

- [ ] **Step 3: Implement in `runExplorer`**
  - Add `cache_creation_input_tokens` and `cache_read_input_tokens` (each `?? 0`) to `usage.input`.
  - Re-check `opts.signal.aborted` right after `create` returns, and before each tool call in the `for (const u of uses)` loop. On abort, set `stopped = "cancelled"` and stop running tools.
    - If tools were skipped, still push a `tool_result` for every `tool_use` (`is_error: true`, content `"Not run: the exploration was cancelled."`). That keeps `messages` valid.
  - When `stop_reason === "max_tokens"`, call `deps.onStep("The model's reply hit the token limit; exploration ended.", st.steps, tokens())` before breaking.
  - Update the comment on `ExploreResult`'s `usage` to say input includes cache reads and writes.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/explore && npm run typecheck`
Expected: all explorer tests pass, and tsc prints nothing.

- [ ] **Step 5: Commit**

```bash
git add server/explore/agent.ts tests/explore/agent.test.ts
git commit -m "fix(explore): budget counts cached tokens; cancel stops a reply's tools; a cut-off reply is reported"
```

---

### Task 2: Writes and their reads share one resource name

**Files:**
- Modify: `server/discovery/label.ts:187-191` (the candidates sent to the model) and `SYSTEM` (line 163, the resource rule)
- Modify: `server/discovery/job.ts:162-166` (the existing-endpoint branch)
- Modify: `catalog/brevo/catalog.json` (the `resource` of 4 actions only)
- Modify: `NOTES.md` (one fact line under the brief 03 proof)
- Test: `tests/discovery/label.test.ts`, `tests/discovery/job.test.ts`, new `tests/catalog/resources.test.ts`

**Interfaces:**
- Consumes:
  - `labelCluster(c, candidates, client, known)`;
  - `verificationEvidence(w: WriteEvidence, r: ReadEvidence): string | null` from `server/agent/verify.ts`;
  - `CatalogIndex` from `server/catalog/search.ts`;
  - the `fakeParse` helper in `tests/discovery/label.test.ts`.
- Produces:
  - each entry of `publicCandidates` sent to the model gains `resource: string`;
  - in `catalog.json`, `contactLists.duplicate`, `contactLists.list`, `contactLists.delete` and `contactLists.checkAutomationDependencies` have `resource: "contacts"`. Their ids do not change.

- [ ] **Step 1: Write the failing tests**

In `tests/discovery/label.test.ts`:

```ts
test("labelCluster sends each public candidate's resource and asks the model to reuse it", async () => {
  const { client, calls } = fakeParse(segLabel);
  await labelCluster(listCluster, [action({ id: "contacts.getLists", resource: "contacts" })], client);
  const user = JSON.parse(calls[0].messages[0].content);
  expect(user.publicCandidates[0]).toMatchObject({ id: "contacts.getLists", resource: "contacts" });
  expect(calls[0].system).toMatch(/resource: when a public candidate is about the same kind of object, use its resource exactly/);
});
```

In `tests/discovery/job.test.ts`, follow that file's existing discovery setup (store, fake client, fake crawl):

```ts
test("re-discovering an endpoint keeps its catalogued resource", async () => {
  // catalog already holds an action for this endpoint's captureKey with resource "contacts";
  // the fake labeller now answers resource "contactLists" for the same endpoint
  // after the run, the action keeps its id AND resource "contacts"
});
```

New `tests/catalog/resources.test.ts`, on the committed catalog:

```ts
import catalog from "../../catalog/brevo/catalog.json";
test("every private-binding write has a read action of the same resource", () => {
  const reads = new Set(catalog.actions.filter((a) => a.verb === "read").map((a) => a.resource.toLowerCase()));
  const orphans = catalog.actions
    .filter((a) => a.verb !== "read" && a.bindings.some((b) => b.kind === "private"))
    .filter((a) => !reads.has(a.resource.toLowerCase())).map((a) => a.id);
  expect(orphans).toEqual([]);
});
test("a duplicated list is verified by a later read of the lists (brief 03)", () => {
  const dup = catalog.actions.find((a) => a.id === "contactLists.duplicate")!;
  for (const readId of ["contacts.getLists", "contactLists.listListsAndSegments", "contactLists.list"]) {
    const read = catalog.actions.find((a) => a.id === readId)!;
    expect(verificationEvidence(
      { resource: dup.resource, verb: "create", params: { sourceListId: 3, listName: "mc-test-private-proof", folderId: 1 }, responseBody: { id: 9 } },
      { resource: read.resource, body: { lists: [{ id: 9, name: "mc-test-private-proof" }] }, params: { limit: 50 }, status: 200 },
    )).toBe("mc-test-private-proof");
  }
});
test('searching "duplicate a list" still finds contactLists.duplicate first', () => {
  expect(new CatalogIndex(catalog.actions as any).search("duplicate a list", {})[0].id).toBe("contactLists.duplicate");
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/discovery/label.test.ts tests/discovery/job.test.ts tests/catalog/resources.test.ts`
Expected:
- the label test fails (no `resource` on candidates);
- the job test fails (the resource becomes `contactLists`);
- the brief 03 test fails for `contacts.getLists` and `contactLists.listListsAndSegments`;
- the orphans and search tests already pass today, since `contactLists` still has reads. They are guards, so the relabel must keep them green.

- [ ] **Step 3: Implement**
  - **`label.ts`:**
    - add `resource: a.resource` to each candidate object;
    - replace the resource rule in `SYSTEM` with: `- resource: when a public candidate is about the same kind of object, use its resource exactly (contact lists are "contacts" in the public API); otherwise a short camelCase plural noun.`
  - **`job.ts`:** in the `if (existing)` branch, also set `label.resource = existing.resource`.
  - **`catalog.json`:**
    - set `resource` to `"contacts"` on the 4 actions above with a one-off `node -e` script that rewrites the file;
    - check that `git diff --stat` shows only those 4 lines;
    - nothing else changes, not ids, replays or order.
  - **`NOTES.md`:** under the brief 03 proof, add one fact line: `- 2026-12-20: both live duplicates recorded verified: false. Cause: the write was labelled resource "contactLists", the reads "contacts" (verify.ts accepts same-resource reads only). Fixed by relabelling the 4 contactLists.* actions to "contacts" and making the labeller reuse the public candidate's resource. Past runs stay unverified (replays keep only answer shapes).`

- [ ] **Step 4: Run all checks**

Run: `npx vitest run && npm run typecheck && npm run check:secrets && (cd python && uv run --frozen pytest -q)`
Expected:
- vitest passes everything;
- tsc is silent;
- check:secrets passes;
- pytest passes 240.

- [ ] **Step 5: Commit**

```bash
git add server/discovery/label.ts server/discovery/job.ts catalog/brevo/catalog.json NOTES.md tests/discovery/label.test.ts tests/discovery/job.test.ts tests/catalog/resources.test.ts
git commit -m "fix: a private write and its read share one resource, so the brief 03 duplicate can be verified"
```

Then send the other session one line for its README draft: "contact-list actions now have resource contacts". No README edit here.

---

### Task 3: Record the brief 03 proof again (live, after the user tops up credit)

**Files:**
- Create: `catalog/brevo/REPLAY_REPORT-proof.md` (renamed from the suite's output)
- Modify: `catalog/brevo/catalog.json` (replay runs, written by the suite), new files in `catalog/brevo/replays/`, `NOTES.md`

**Interfaces:**
- Consumes:
  - Task 2's catalog;
  - `npm run replay:suite`. It writes `catalog/brevo/REPLAY_REPORT.md`, overwriting the reads report.

- [ ] **Step 1: Ask for the go-ahead.**
  - Say the cost: about $0.05–0.10, from `REPLAY_REPORT-writes.md`, where 7 actions cost $0.05.
  - Ask the user to top up the Claude Console credit.
  - Wait for a yes.
- [ ] **Step 2: Run.**
  - Command: `npm run replay:suite -- --product brevo --actions contactLists.duplicate --writes --binding private`
  - Expected: a 201 duplicate followed by a read, and in the report a run with `verified` true and evidence `mc-test-…`.
- [ ] **Step 3: Keep both reports.**
  - `mv catalog/brevo/REPLAY_REPORT.md catalog/brevo/REPLAY_REPORT-proof.md && git checkout catalog/brevo/REPLAY_REPORT.md`
  - Then check `node -e 'const a=require("./catalog/brevo/catalog.json").actions.find(a=>a.id==="contactLists.duplicate");console.log(a.replay.status)'` prints `verified`.
- [ ] **Step 4: Clean up the new mc-test list.**
  - In the web chat (`http://127.0.0.1:5173`), ask a fresh agent to delete it. The user clicks Approve.
  - This also gives `contactLists.delete` its first run.
  - If the user skips it, write the list name and id in NOTES as left in the account.
- [ ] **Step 5: NOTES fact line, secrets check, commit.**
  - In `NOTES.md`, add one fact line: chat id, list id and the evidence string.
  - `npm run check:secrets` must pass.
  - Then:

```bash
git add catalog/brevo NOTES.md
git commit -m "evidence: a fresh agent's private list duplicate, verified by its later read"
```
