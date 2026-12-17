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
5. Wrote the design spec and a 14-task plan (`docs/superpowers/`), then built task by task with test-first steps. The ledger of decisions is in `.superpowers/sdd/.../progress.md` (local, gitignored).

## Verified so far (this machine)
- `npm test`: 84 tests pass (vault crypto, catalog merge/replay status, redaction, OpenAPI ingest, auth probe, cookie matching, normalize/clustering/schema inference, header recipes, Playwright crawl of a local site, labelling with a fake model, discovery job, executor error classes, agent loop with a scripted model, HTTP API).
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
- Brevo `openapi.json` is HTML, not a spec. Fixed by following its links.
- Broken `oneOf` in Brevo specs. Fixed with the free-form body fallback.
- React "destroy is not a function". Fixed with the `scrollIntoView` Promise cleanup fix.
- tsx can't import Windows absolute paths in ESM scripts, so the helper scripts live in `scripts/` and use relative imports.
