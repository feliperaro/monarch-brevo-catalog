# Build notes (facts only, kept for the submission write-up)

These are raw facts for writing the email yourself; the brief asks for that explanation in your own words.

## Tools and models
- Built with Claude Code (model: Claude Opus 5.5) for design, the plan, implementation and tests.
- App model: `claude-opus-5-5` through `@anthropic-ai/sdk` (Messages API). Endpoint labelling uses structured outputs (`messages.parse` + zod) at effort `low`. The chat agent uses a manual tool loop at effort `medium`, with server-side refusal fallbacks (`fallbacks: "default"`) and prompt caching.
- Stack: Node 24, TypeScript, Hono, Playwright (Chromium), React + Vite, Vitest, Ajv, MiniSearch, zod.

## Process (in order)
1. Read the brief and monarchagents.ai ("Product Graph": public APIs + hidden endpoints).
2. Found Brevo's OpenAPI via `developers.brevo.com/llms.txt`. `openapi.json` turned out to be an **HTML index of 14 sub-specs**, so the spec finder follows HTML indexes. There are 315 operations, auth by `api-key` header plus OAuth2 bearer.
3. Found 15 request bodies in Brevo's specs with broken `oneOf` references (variants with only a description). They fall back to one free-form `body` param that carries the request description.
4. Rendered `login.brevo.com` headless: password, Google, Apple and SAML options are detected.
5. Wrote the design spec and a 14-task plan (`docs/superpowers/`), then built task by task with test-first steps. Decisions taken along the way are listed at the end of this file.
6. A fresh Claude reviewer read the whole branch. It found 1 critical issue (captured request bodies, including CSRF tokens and real emails, would have been written into the committed catalog) and 11 important ones (query constants and form bodies replayed wrong, verification too easy to satisfy, duplicate actions on re-discovery, chat history broken after a tool error, `ant auth login` not detected on Windows, secret-scan false positives, vault write race, no Host/Origin check on the local API). All were fixed, each with a failing test first (`tests/review-fixes.test.ts`).
7. Pushed to a private GitHub repo and opened PR #1. A code review of the PR found 13 more important issues: two endpoints given the same id collapsed into one; a write could be "verified" by an unrelated read that happened to contain the same small id (and keys like `paid` counted as ids); one badly encoded cookie crashed discovery; replay files were not scrubbed with the session's real values; responses over 20,000 characters lost key-based redaction; validation errors were recorded as failed replays; labelling API errors looked like "not a business action" (0 private actions, no error); secret headers shared one vault entry per header name; catalog.json could be read half-written and lost updates when the server and the replay suite wrote at once; fields captured as `null` could never be set; the first-pass scrub replaced replay constants with `[REDACTED]`; switching tabs lost a running recording's Stop button and the chat transcript; forgetting the web session left captured tokens in the vault. All 13 were fixed, each with a failing test first (`tests/pr1-review-fixes.test.ts`). It also found that an email in a captured URL leaked through the endpoint key.

## Verified so far (this machine)
- `npm test`: 117 tests pass (vault crypto, catalog merge/replay status, redaction, OpenAPI ingest, auth probe, cookie matching, normalize/clustering/schema inference, header recipes, Playwright crawl of a local site, labelling with a fake model, discovery job, executor error classes, agent loop with a scripted model, HTTP API).
- Real Brevo, no account needed: spec discovery returns 14 specs / 315 actions with unique ids. The auth probe returns apiKey + oauth2 + webSession(login.brevo.com).
- UI: headless-Playwright screenshots of Connect / Catalog / Chat against `npm run dev`. Fixed a React crash on the way: current Chromium returns a Promise from `scrollIntoView`, and my effect returned it as the cleanup.

## Not yet done (needs your accounts)
- [ ] Anthropic credentials on this machine (`ant auth login` or `ANTHROPIC_API_KEY`): there were none when this was built.
- [ ] Free Brevo account: save the API key, sign in to the web session.
- [ ] Full discovery + guided recording on Brevo → private / both actions with captures.
- [ ] Fresh-agent private action + check in the Brevo UI. Record the runId here: `______`
- [ ] Brief's prompt (Eduardo → Newsletter) in a fresh chat. runId: `______`
- [ ] `npm run replay:suite -- --product brevo --writes` → `catalog/brevo/REPLAY_REPORT.md`
- [ ] `npm run check:secrets` clean before pushing.

## Problems hit and fixes
- Windows tooling left mixed CRLF/LF line endings. Normalised to LF, with `.gitattributes`.
- Brevo `openapi.json` is HTML, not a spec. Fixed by following its links.
- Broken `oneOf` in Brevo specs. Fixed with the free-form body fallback.
- React "destroy is not a function". Fixed with the `scrollIntoView` Promise cleanup fix.
- tsx can't import Windows absolute paths in ESM scripts, so the helper scripts live in `scripts/` and use relative imports.

## Decisions taken during the build (with what each costs if wrong)
- Setup: Ruling: worked on branch `build` in a fresh repo (no worktree) — new repo with only docs on main, nothing to isolate from — cost if wrong: none, main untouched.
- Task 2: Ruling: CatalogStore constructor takes (dir, product) — Catalog.product must be stamped on an empty catalog — cost if wrong: trivial signature change. Search visibility filter 'public'/'private' also returns 'both' (they have that binding) — cost if wrong: agent sees a few extra results.
- Task 4: Ruling: findOpenApiSpec → findOpenApiSpecs returning {urls, specs[]} — Brevo's openapi.json is an HTML index of 14 sub-specs — cost if wrong: none, callers flatMap. Unresolvable oneOf bodies (15 in Brevo) become one free-form 'body' param carrying the requestBody description — cost if wrong: agent must shape those bodies itself. Smoke: 14 specs, 315 actions, 315 unique ids.
- Task 5: Ruling: probeAuth also returns specUrls + specs — lets /api/probe run publicOnly ingest without refetching — cost if wrong: none. Smoke on real brevo.com: apiKey(api-key) + oauth2 + webSession(login.brevo.com: password, google, apple, sso).
- Task 6: Ruling: manual Brevo sign-in check deferred to Task 14 live run — needs the user's own Brevo account — cost if wrong: login-window bugs surface later. Added refs helper (vault ref names) + loadStorageState + cancelLogin — cost: none.
- Task 7: Ruling: attachRecorder takes a BrowserContext (not a Page) — records popups/new tabs too — cost if wrong: none. RawExchange type lives in normalize.ts (pure) and is re-exported by recorder.ts — keeps unit tests free of Playwright. Header recipes also add static origin/referer from the capture page origin. Crawler DENY list widened (billing/upgrade/payment/cancel/deactivate) for safety.
- Task 8: Ruling: labelling uses client.messages.parse without server-side fallbacks (refusal → cluster skipped, logged) — parse is the non-beta structured-output helper; a refused endpoint label is low-cost — cost if wrong: a few endpoints unlabelled. Live labelling smoke deferred: no Anthropic credentials on this machine (no ANTHROPIC_API_KEY, no ant CLI).
- Task 9: Ruling: SESSION_EXPIRED on any 2xx text/html from a private binding (not compared with the capture's content type) — captured private endpoints are JSON by construction (normalize drops html) — cost if wrong: an endpoint that legitimately returns HTML is misreported. Unfilled '<param>' placeholders are dropped from bodies.
- Task 10: Ruling: startDiscovery deps gain findSpecs/recordFn injection points; labelled private ids colliding with an unrelated public id get an 'App' suffix; expandSecrets (cookie/localStorage values inside the stored session JSON) added to redact.ts and reused by check-secrets — cost if wrong: none.
- Task 11: Ruling: no strict:true on tools — execute_action.params is free-form and strict needs every property required — inputs are validated by Ajv in the executor instead — cost if wrong: occasional malformed tool input, reported back as VALIDATION. Ruling: successful read runs count as verified (the returned data is the evidence); writes need the isVerifiedBy pairing — cost if wrong: reads look more 'verified' than a strict reviewer would accept. Approval also required for verb 'send' (plan: delete+send).
- Task 12: Ruling: createApp lives in server/app.ts, server/index.ts only boots — keeps tests free of listen/static — cost: none. API key is validated before it is kept (401/403 → restored previous / deleted). Added /api/connect/forget, /login/cancel, /discovery/:id/cancel. Chat/full discovery return 400 with setup instructions when Claude is not configured.
- Task 13: Ruling: Brevo-specific API-key hint in the Connect card only renders when product === 'brevo' (UI copy, not server code) — cost: none. Verified with headless Playwright screenshots of all 3 pages against npm run dev; fixed a React cleanup crash (scrollIntoView returns a Promise in current Chromium).
- Task 14: Ruling: live Brevo steps (2–5: discovery with session, recording, fresh-agent private proof, brief prompt, replay suite run) not executed — they need the user's Brevo account and Anthropic credentials, neither available on this machine — cost if wrong: replay evidence and private actions are still missing from catalog/brevo until the user runs them; NOTES.md has the checklist. Committed the public catalog (315 actions) generated by the probe.
- Final: Ruling: finding 12 (no private actions/replays committed yet) — not a code defect; needs the user's Brevo account and Anthropic credentials, checklist in NOTES.md — cost if wrong: submission lacks private evidence until the live run.
- Final: Ruling: verification now requires distinctive evidence (email, mc-test-, free text with a space, ≥12 chars, or an id the write returned, same resource unless by id) — a single short word like a first name no longer verifies — cost if wrong: some genuine writes show "unverified" and need a second read.
- Final: Ruling: re-discovery keeps the existing action id for a known endpoint even when the new label matches a different public op — stability of replay history over re-labelling — cost if wrong: a better public match found later is ignored until the action is removed.
- Final: Ruling: declined-to-judge (Brevo form bodies / query constants / CSRF-in-body, exact "unrecognised IP" 401 body, fallbacks beta accepted for claude-opus-5-5, crawler coverage) — all depend on the live run; the code now handles each case either way, and an API rejection of the fallbacks beta would surface as a chat error — cost if wrong: first live chat errors until the betas line is removed.
- Final: Ruling: line endings normalised to LF with .gitattributes (repo was mixed CRLF/LF from Windows tooling) — cost: one whitespace-only commit.
- PR1: Ruling: when two endpoints get the same action id, the later one becomes `<id>App`, then `<id>App2`… (the old public-collision suffix) — cost if wrong: a less pretty id, no lost binding.
- PR1: Ruling: a write is verified only by a read of the same resource, ids included — cost if wrong: a write confirmed by a read whose catalog resource is named differently (e.g. `lists` vs `contacts`) shows unverified.
- PR1: Ruling: if labelling fails for every endpoint the discovery job ends with the error; if only some fail they are left out with a warning naming the first error — cost if wrong: a flaky model run needs a re-run to pick up the missed endpoints.
- PR1: Ruling: only VALIDATION and NOT_CONNECTED are kept out of replay history; NETWORK, AUTH and SESSION_EXPIRED still count as failed replays — cost if wrong: a local network blip marks an action failed until the next good run.
- PR1: Ruling: forgetting the web session deletes every session-derived vault entry; signing in again without forgetting keeps them, so the same account's replays keep working — cost if wrong: switching accounts without pressing Forget replays the old account's captured header tokens.
- PR1: Ruling: captured constants that hold a session value or a real email (body, path segment, query value, header) move to cookie/vault recipes; the endpoint key is stored as a hash when the URL itself holds one — cost if wrong: such constants are replayed exactly as captured (as the app sent them).
- The brief PDF is kept in the repo at `docs/brief/` (copied from Downloads on request).
