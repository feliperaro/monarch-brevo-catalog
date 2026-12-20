# Agent Action: map a real product into actions an AI agent can run

Give it a product URL (built and tested on **Brevo**). It:

1. **Connect:** finds how you can authenticate (the API key from the public OpenAPI spec, plus the web login page and its options) and walks you through connecting **your own** account. Each product you detect is one connection; Brevo is the one this was built on.
2. **Explore catalog:** discovers business actions:
   - **public:** every operation in the product's published OpenAPI spec (Brevo: 14 specs, 315 operations), plus what its published Postman collection documents and the specs leave out (Brevo: 21 more, mostly the Reseller API), for 336 public actions
   - **private:** requests the signed-in web app makes that the public API doesn't document. We captured them beforehand (a read-only crawl, a guided recording and a model-driven explorer, all in our own account), templated and grouped them, and the model labelled them as business actions; each one keeps its redacted capture. A reviewer does not explore: **Run discovery** needs no sign-in. It reads the public spec, then the web app's **public JavaScript** (93 files) for the internal API hosts it calls (65), and cross-checks every captured private action against them (`catalog/brevo/js-discovery.json`, 30 of 32 hosts named).
   - **both:** a captured request that the model matched to the documented operation with the same effect
3. **Chat:** a fresh agent per chat (our loop; the model picks each step) finds and runs actions through three catalog tools. Private actions run as **plain HTTP** with your session's cookies and the header recipe learned from the capture. Nothing clicks through the UI at execution time. Each call is saved as replay evidence, and writes are verified by a later read.

## Quick start

Requirements: Node 24+, Windows/macOS/Linux, a free Brevo account, Anthropic API access.

```bash
npm install
npm run setup          # creates .env with a random APP_SECRET and installs Playwright Chromium
```

**The model:** whoever runs the server sets it once: run `ant auth login` (browser sign-in to the Claude Console, no key to copy), or put `ANTHROPIC_API_KEY=...` in `.env`. Model usage is billed to that account. The model defaults to `claude-opus-5-5`; set `MODEL=` in `.env` to change it. The key stays on the server and is never sent to the browser; the person using the app only connects their own Brevo account.

```bash
npm run dev            # API on 127.0.0.1:5174, UI on http://127.0.0.1:5173
```

The app has no sign-in of its own: it is meant to run on the reviewer's own machine. The server listens on 127.0.0.1 only and refuses other Host names and cross-site origins. A public deploy would need an auth layer in front of it.

The UI is the brief's three parts as three steps: **1 Connect**, **2 Explore catalog**, **3 Ask the agent**. Each step shows ✓ done, ⚠ needs attention or · to do, and the app opens on the first step that is not done.

Optional: `PRODUCT_URL` and `PRODUCT_API_KEY` in `.env` connect the product on start (Detect runs and the key is checked and stored). Running private actions still needs **Sign in**.

### Assumptions

- Brief 04 asks "Can we sign in…": we read it as signing in to **your own Brevo account** through the app (step 1). The app has no accounts of its own; it runs on the reviewer's machine, on 127.0.0.1 only.
- Private actions are discovered once by us and shipped in the catalog with their captures. Brevo's internal APIs accept only the signed-in session cookie (measured on 2026-12-19: 200 with it, 403 without it, 403 with the API key), so running one needs you to sign in; discovering them again does not.

### Walkthrough

1. **Connect:** click **+ Add a product** (open by default the first time), enter `https://www.brevo.com` and click **Detect auth methods**. The app finds Brevo's OpenAPI specs (via `developers.brevo.com/llms.txt`) and the login page (`login.brevo.com`: password, Google, Apple, SAML), adds the 315 public actions to the catalog, and lists Brevo under **Connections** with the state of each door. Below it, the ways to connect are numbered and say where each was found.
   - **API key (public actions):** in Brevo, go to *Settings → SMTP & API → API Keys → Generate a new API key*, then paste it in the card. It is checked with a parameter-free read call, then stored **encrypted** in `data/vault.enc` (AES-256-GCM, key = `APP_SECRET`). The UI never gets it back. The app tests the saved key on each visit: if Brevo blocks this machine's IP (*"Blocked: unrecognised IP address"*), the card shows the IP, a link to *Security → Authorised IPs* and **I approved it, check again**. Home IPv6 addresses change often; turning IP blocking off there avoids approving each one.
   - **Sign in (to run private actions):** click **Sign in**, sign in yourself in the window that opens (2FA and captchas are fine), wait for the dashboard, then click **I'm signed in**. Cookies and localStorage are stored encrypted in the same vault.
2. **Explore catalog:** click **Run discovery** and follow the phases (public → javascript → save) and the live log: one line per captured private action, ✓ when its host is named in Brevo's public JavaScript. It needs no sign-in and no model; **Refresh public API** re-reads only the spec. Filter by visibility (public / private / both) and replay status. Click an action to see its bindings, input schema, **captures** (redacted request/response) and **replay runs**.
3. **Ask the agent:** click **New chat (fresh agent)** and ask in plain language. For example: *"Create a contact for Eduardo (eduardo@example.com) and add him to the Newsletter list."* Tool cards show every request and response. A green "verified" chip appears when a write is confirmed by a later read of the same resource: a create by the new id (or a distinctive value it sent) in the read, an update by its new values, a delete by a lookup of the item that answers 404 or no longer contains it. Deletes and sends wait for your approval, and so does any HTTP DELETE request or action whose verb is "other" (a private action's verb comes from the model's label, so the request method is checked too). Public operations that delete through POST (`deleteHardbounces`, `.../remove`) are catalogued as deletes.

## Where the data lives

- `data/vault.enc`: the Brevo API key and web session, encrypted
- `data/activity.jsonl`: the actions the agent ran (action, binding and outcome; no params or results), shown beside the chat
- `data/workspace.json`: every connection (product URL and the methods Detect found) and which one is current
- `data/discovery-last-<product>.json`: the last discovery's log, shown on step 2

`data/` is gitignored.

## Run with Docker

The image holds the app, Chromium and a virtual display. The app's browser (login, recording, the model exploring) shows inside the web page through noVNC, so you can sign in there.

```bash
npm run setup                      # once, for .env and APP_SECRET (or copy .env.example and fill it in)
mkdir -p data                      # owned by you; Docker would create it as root
export UID GID=$(id -g)            # bash does not export UID; compose reads both to run as you
docker compose up --build
```

Open http://127.0.0.1:5174. Both ports are published on `127.0.0.1` only. Keep it that way: the API has no sign-in, so publishing 5174 or 6080 on `0.0.0.0` (for example `docker run -p 5174:5174`) lets anyone on the network run actions with your Brevo credentials and open the noVNC browser. Use the compose file. The container runs as your user, so `data/` (the encrypted vault) and `catalog/` stay yours and still work with `npm run dev`. Inside the container, the model needs `ANTHROPIC_API_KEY` in `.env`: an `ant auth login` profile on the host is not visible to it.

## Run on AWS

The model can run in Amazon Bedrock (AWS credentials, billing and region) instead of the Anthropic API:

1. In the Bedrock console, request access to Claude Opus 5.5 in your region (`anthropic.claude-opus-5-5`).
2. In `.env`: `CLAUDE_PROVIDER=bedrock` and `AWS_REGION=us-east-1` (or your region). Leave `ANTHROPIC_API_KEY` empty.
3. Start one EC2 instance with Docker and an instance role allowed to call `bedrock-mantle:CreateInference` on that model. Copy the repo and `.env`, then run `mkdir -p data` and `docker compose up -d`.
4. Nothing is exposed publicly: reach it through SSH, `ssh -L 5174:127.0.0.1:5174 -L 6080:127.0.0.1:6080 ec2-user@<host>`, then open http://127.0.0.1:5174 on your machine.

On Bedrock the server-side refusal fallback (`fallbacks`) is not available, so a refused request ends that turn. Everything else (the chat agent, structured-output labelling and the explorer's tool runner) uses the same code through `AnthropicBedrockMantle` from `@anthropic-ai/bedrock-sdk`.

A hosted, multi-user version is out of scope on purpose. Each user's vault holds their own session cookies and API key. Hosting it would need per-user isolation of vaults and browsers, real authentication in front of the API, and a review of what may run against other people's accounts. A single-user instance reached over SSH avoids all of that.

## Proving it end to end

- **Brief 04 replays:** `catalog/brevo/REPLAY_REPORT.md` lists each private / both read action, whether a fresh agent repeated it (25 of 28 on 2026-12-20), with links to its replay run and its captures.
- **Brief 03, done on 2026-12-19:** a fresh agent in a new chat duplicated the Newsletter list as `mc-test-private-proof` through the private action `contactLists.duplicate` (`POST contacts-api-v2.brevo.com/lists/duplicate`, 201), with no UI involved. Verified by its later read and in Brevo's Lists page. Evidence and details: NOTES.md, "Brief 03 proof", and `catalog/brevo/replays/40ada0c7-8b0e-445a-a21b-87f9aea45ce6.json`.
- **Fresh agent + private action:** after discovery, open a new chat and ask for a private-only action (filter the catalog by `private`). The agent calls `execute_action` with `binding: "private"`, which is an HTTP request built from the capture, then verifies with a read. Check the result in the Brevo UI too.
- **Postman collection:** `npm run import:postman -- --product brevo --file "<collection .json>"` adds the operations a product's Postman collection documents but its OpenAPI specs don't. The specs stay the source of truth: an operation they already have (same method and path) is skipped, and re-running replaces earlier imports. Requests are sent to the specs' API base and key header (a collection's own `baseUrl` is often a Postman mock). Entries that contradict themselves (a DELETE with no id, a GET named "Create…") and requests to another API with its own credential are skipped. `catalog/<product>/POSTMAN_IMPORT.md` lists what was added and what was skipped, and why.
- **Replay suite:** `npm run replay:suite -- --product brevo --visibility private --writes` runs every selected action in its own fresh chat and writes `catalog/brevo/REPLAY_REPORT.md`, with links to each replay run and its captures. Without `--writes` it runs reads only, enforced: any call that is not a GET of a read action is refused before it reaches Brevo (a private action's verb comes from the model's label, so a "read" that POSTs is refused too). Deletes, sends and "other" actions are always declined.
- **Local API only:** the server listens on 127.0.0.1. It refuses other Host names (DNS rebinding), cross-site Origins and non-JSON POST bodies.
- **No secrets in the repo:** `npm run check:secrets` scans `catalog/` for generic key and token patterns **and** for the actual values in your local vault. Run it before committing.

## The catalog format

`catalog/<product>/catalog.json` is a list of **business actions**:

```jsonc
{
  "id": "contacts.addContactToList", "name": "Add existing contacts to a list", "verb": "create",
  "visibility": "public | private | both",
  "bindings": [{
    "kind": "public | private", "method": "POST", "baseUrl": "https://api.brevo.com/v3",
    "pathTemplate": "/contacts/lists/{listId}/contacts/add",
    "auth": { "type": "apiKey", "header": "api-key", "ref": "brevo:apiKey" },        // or { type: "session", headers: [header recipes] }
    "inputSchema": { /* JSON Schema the agent fills */ },
    "params": [{ "name": "listId", "in": "path", "pointer": "listId" }],            // where each input goes (path / query / JSON pointer)
    "bodyTemplate": { /* private only: captured body with <param> placeholders */ },
    "source": { "type": "openapi", "operationId": "..." }                           // or { type: "capture", captureIds: [...] }
  }],
  "replay": { "status": "verified | failed | untested", "runs": [{ "runId": "...", "freshAgent": true, "verified": true }] }
}
```

- `catalog/<product>/captures/*.json`: the redacted request/response behind each private binding.
- `catalog/<product>/replays/*.json`: one file per agent call: params, redacted request, response, and `verifiedBy`.
- `ref` values name entries in the encrypted vault, never the secrets themselves. Session header recipes say where a header comes from at replay time: `static`, a `cookie` (double-submit CSRF), or a `vault` value.
- Private bindings may also carry `queryTemplate` (query constants the app always sends), `bodySecrets` (body fields such as a CSRF token, or any constant holding a session value or real email) and `urlSecrets` (the same for a path segment `{_sN}` or a query key). Secrets are rebuilt at replay time from a cookie, a localStorage item of the stored session (e.g. a bearer token, so a new login fixes it) or the vault; the templates never hold them. Vault entries are per endpoint, and **Forget** on the web session removes all of them.
- `captureKey` ties a private binding to its endpoint, so re-running discovery updates the same action.
- `replay.byBinding` gives the status per binding, so a "both" action shows whether its private binding was replayed.

**Why this shape:** the agent reasons over business actions ("add a contact to a list"), not raw endpoints. JSON Schema inputs map directly onto tool-use schemas. Several bindings per action make "both" concrete: same effect, two ways to run it.

## How the agent uses the catalog

300+ actions are too many to load as tools, so the agent gets three meta-tools: `search_catalog` (BM25/fuzzy over names, descriptions, paths), `describe_action` (schemas and bindings), and `execute_action` (validates params with Ajv, then runs the binding). The system prompt tells it to look up ids with reads instead of guessing, prefer public bindings unless an action is private-only, and verify every write with a read. Errors come back typed (`VALIDATION`, `AUTH`, `SESSION_EXPIRED`, `NOT_CONNECTED`, `HTTP`, `NETWORK`) so the agent can fix its params or tell you what to reconnect.

## Architecture

```
server/
  connect/   authProbe (spec + login page detection), session (headful login → vault, cookie jar)
  discovery/ openapi (spec finder + ingest), crawler + recorder (Playwright network capture),
             normalize (filter, path templating, clustering, schema inference), authRecipe,
             label (model structured output → business action, public matching), job (phases + SSE events)
  catalog/   schema (zod), store (merge-safe JSON files), search (MiniSearch), redact (+ secret scan)
  exec/      executor (bindings → HTTP, error classification, redaction)
  agent/     tools, loop (manual Messages-API tool loop, approvals, replay recording), verify, prompt
  app.ts     Hono REST + SSE API (binds 127.0.0.1 only)
web/         Vite + React: Connect, Catalog, Chat
scripts/     setup, check-secrets, replay-suite, smoke-openapi, smoke-probe, ui-screens
```

Nothing under `server/` is Brevo-specific: the product id, spec location, login page, app origin, private endpoints and header recipes are all discovered.

## Python client (second, independent caller)

`python/` holds a Python program that shares no code with this app. It calls Brevo using only `catalog/brevo/catalog.json`
and the encrypted vault. It has:

- a scripted `run` command, with an optional verifying read;
- a fresh `agent` (our loop + the model) with the same three catalog tools;
- a `suite` command that is the replay suite's Python twin;
- a `cleanup` command for test data.

Its evidence goes to `catalog/brevo/replays-python/` and `PYTHON_REPLAY.md`. Python tests compare it against a golden
file exported from the TS functions (`npm run export:golden`), so the two builders can't drift apart without a test
failing. See [python/README.md](python/README.md).

### Why not Brevo's Python SDK or MCP server?

Brevo ships an official Python SDK ([`brevo-python`](https://developers.brevo.com/guides/python)) and points AI tools at
its MCP server. Both are good ways to call Brevo's **public** API with an API key. This project does not use them in
its execution path, on purpose:

- **They cannot reach private actions.** Those exist only in the signed-in web app (session cookies, CSRF headers,
  internal endpoints). The catalog's private bindings come from discovery; no SDK method exists for them.
- **The catalog is the product.** Both callers (the TS agent and this Python client) run every action, public or
  private, from `catalog.json` alone. If the catalog were missing a header recipe, a field or a param mapping, their
  calls would fail, and that is the point: a run through the catalog is evidence that the catalog is complete. A call
  through the SDK would prove nothing about it.

```
Brevo web app + public API spec ──discovery──▶ catalog.json ──▶ TS app / agent
                                                            └─▶ Python client
```

A possible next step is to use the SDK as an independent checker, never as a fallback: after a public write through the
catalog, read the object back through Brevo's own client and report that check separately.

## Tests

```bash
npm test               # vitest: 152 tests (unit + a Playwright crawl against a local fixture site + golden-file check)
npm run typecheck
cd python && uv run pytest -q   # 215 Python tests
```

## Known gaps / next steps

- Brevo's tracker API (`in-automate.brevo.com`: identify, track event/page/link) is in the Postman collection but not in the catalog: it takes a separate "ma-key" that the Connect page does not collect. Postman-only actions have no documented required fields (a collection shows examples, not a schema), so the agent learns them from `VALIDATION`/HTTP 400 answers.
- **Writes only come from recording.** The crawler only navigates. Private create/update/delete actions come from the guided recording. Next: an LLM explorer that opens "create" forms and submits them with `mc-test-` data in a sandbox account.
- **Endpoints that were never triggered are missed.** The public JavaScript read finds the internal API hosts (65) but not yet their paths: Brevo's per-product bundles load from a manifest the read does not follow. `catalog/brevo/app-map.md` lists the calls each app page makes, mapped by hand in a signed-in browser; turning those into catalog actions needs a capture each.
- **Session lifetime:** expired sessions are detected (`SESSION_EXPIRED`) but not refreshed automatically. Reconnect on the Connect page. Brevo revokes a session whose cookie arrives with a non-browser user-agent, so every private call sends the identity of the browser you signed in with; a new login window may ask for Brevo's new-device check (a code by email) first.
- **"Verified" needs the same resource:** a private write followed by a read of another resource name (`contactLists.duplicate`, then `contacts.getLists`) is not marked verified, even when the read shows the result.
- **OAuth** is detected but not implemented or shown (the API key covers public actions).
- **One user, one machine:** the vault, chats and jobs are local and in memory. There is no multi-tenant auth.
- **Numeric contact attributes fail validation.** Brevo's `attributes` schema is a `oneOf` of number, integer, string,
  boolean and array. With Ajv's type conversion, `30` or `true` matches several branches and is rejected as `VALIDATION`.
  Text and array attributes work. The Python client matches this behaviour on purpose.
- **Smaller rough edges:**
  - A chat turn keeps running if the browser tab closes.
  - A refused request stays in that chat's history.
  - A private 403 is always reported as an expired session.
  - Fields that were `null` in a capture get an unusable `null` type in the input schema.
  - Signing in through an SSO popup can record the wrong app origin.
- **"Both" matching** relies on the model comparing the endpoint with the top-5 candidates found by search. Endpoints it doesn't match stay "private" even when a public equivalent exists.
