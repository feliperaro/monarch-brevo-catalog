# Brevo Agent Catalog

A prototype for exploring how an AI agent can safely use a SaaS product on a
person's behalf. Built around Brevo, it turns product capabilities into a
catalog of actions that an agent can discover, understand, and run.

## Quickstart

You need Node.js 22.12 or newer, Anthropic API access, and a Brevo account (the
free plan works).

```bash
git clone https://github.com/feliperaro/monarch-brevo-catalog
cd monarch-brevo-catalog
npm install
npm run setup     # creates .env (with APP_SECRET) and data/, installs Chromium
```

Add `ANTHROPIC_API_KEY` to `.env`, or run `ant auth login`. Then:

```bash
npm run dev       # UI on http://127.0.0.1:5173, API on http://127.0.0.1:5174
```

Open <http://127.0.0.1:5173> and follow the three steps:

1. **Connect:** enter `https://www.brevo.com` and click **Detect auth methods**.
   - Paste a Brevo API key (Brevo → SMTP & API → API keys) and click **Save**.
     If Brevo blocks this machine's IP, Connect names the address. Click
     **Open Authorised IPs**, approve it there (or turn IP blocking off), then
     click **I approved it, save again**.
   - To run private actions, click **Sign in** and sign in to your account in
     the window that opens. Brevo may ask you to confirm the new device by
     email. Wait for the dashboard, then click **I'm signed in**.
2. **Explore catalog:** click **Run discovery** and follow its progress. Browse
   the actions labelled public, private or both, with their inputs and
   captures. The **Tested** column says whether an agent run verified each one
   (✓ Verified, Not yet, Failed). The shipped catalog can be browsed straight away; the
   step turns ✓ once a discovery run finishes on your machine.
3. **Ask the agent:** click **New chat** and ask in plain language.
   - The brief's example, *"Create a contact for Eduardo (eduardo@example.com)
     and add him to the Newsletter list."*, is the first sample button. It needs
     a list called **Newsletter** in your Brevo account; a new account may not
     have one, so create it first.
   - For a private action, try *"Duplicate one of my contact lists as
     mc-test-copy, then show me it exists."* Brevo's public API cannot duplicate
     a list, so the agent runs the private action.
   - Deletes, sends and unclear actions wait for your approval, for up to 15
     minutes.

## The problem

Agents need more than a product's public API documentation. Important workflows
may be undocumented, exposed only through the web app, or described as low-level
endpoints that are difficult for an agent to use reliably.

## The mission

Build a product-agnostic path from a SaaS product to an agent-ready catalog:
describe capabilities as business actions, connect them to public or captured
endpoints, and provide evidence and safeguards when an agent runs them.

## How it works

1. **Connect:** identify public authentication options and the product's login
   page. The user supplies their own API key and, when needed, signs in to their
   own web account.
2. **Discover:** import public OpenAPI operations and read the app's public
   JavaScript for the internal API hosts it calls, without signing in. Brevo's
   private actions came from a guided recording of a signed-in session, made
   once and committed with their captures.
3. **Build the catalog:** group and template captured requests, infer inputs,
   and use the model to label them as business actions. A private action can be
   matched to a public action when both appear to perform the same operation.
4. **Use actions:** a fresh agent searches and describes actions, then
   executes them through catalog tools. Private actions replay HTTP requests;
   they do not automate UI clicks.
5. **Keep evidence:** calls are saved as replay records. Writes can be checked
   by a later read of the affected resource.

For Brevo, the catalog has 371 actions: 339 public, 26 private and 6 both (a
private action matched to a public one). The public ones come from Brevo's
OpenAPI specs and its Postman collection. The private ones ship with their
captures and replay evidence in `catalog/brevo/`.

A fresh agent has verified 31 of them: 22 private, 5 both and 4 public
(`contacts.createContact`, `contacts.getContactsFromList`, `contacts.getFolders`,
`contacts.getList`).

## Catalog format

The catalog is one JSON file per product,
[`catalog/brevo/catalog.json`](catalog/brevo/catalog.json). Each entry is a
**business action**, not an endpoint. This is the private-only action from the
brief 03 proof, shortened:

```json
{
  "id": "contactLists.duplicate",
  "name": "Duplicate a contact list",
  "resource": "contacts",
  "verb": "create",
  "visibility": "private",
  "discoveredBy": "recording",
  "bindings": [{
    "kind": "private",
    "method": "POST",
    "baseUrl": "https://contacts-api-v2.brevo.com",
    "pathTemplate": "/lists/duplicate",
    "auth": { "type": "session", "ref": "brevo:storageState" },
    "inputSchema": { "type": "object",
      "properties": { "sourceListId": { "type": "integer" },
                      "listName": { "type": "string" },
                      "folderId": { "type": "integer" } },
      "required": ["sourceListId", "listName", "folderId"] },
    "bodyTemplate": { "source_list": "<sourceListId>", "list_name": "<listName>",
                      "folder_id": "<folderId>" },
    "source": { "type": "capture", "captureIds": ["5873f521fe-1797660304519-0"] }
  }],
  "replay": { "status": "verified", "byBinding": { "private": "verified" },
              "runs": [{ "runId": "94e61086-…", "freshAgent": true, "verified": true }] }
}
```

Why it is shaped this way:

- **One action, one or more bindings.** People ask for outcomes ("duplicate my
  list"), so the agent chooses an action first and a way to run it second. A
  public binding (API key) and a private binding (web-app request with the
  signed-in session) share the same fields; only `auth` differs. That is how an
  action is labelled `both`. It is also why a private action runs as a single
  HTTP request rather than UI automation.
- **Secrets by reference.** `auth.ref` names an entry in the local encrypted
  vault (`brevo:apiKey`, `brevo:storageState`). No key, cookie or token is
  stored in the catalog, so the file can be public and each user brings their
  own account.
- **JSON Schema inputs.** The model reads the same schema it uses for tool calls.
  The app checks params against it before sending, so a wrong field name comes
  back to the agent and never reaches Brevo.
- **Three tools, not 371.** The agent gets `search_catalog` (up to 8 matches),
  `describe_action` (one action in full) and `execute_action`. It does not need
  every action loaded as a separate model tool, and the catalog can grow, or
  cover another product, without changing the agent.
- **Evidence lives with the action.** Each private binding points to the
  capture it came from. `replay` records every fresh-agent run per binding.
  `verified` is set only when a later read in the same chat confirms the
  change, or when a 404 confirms a delete. An HTTP 2xx alone does not count.
- **A plain file.** The catalog can be diffed in git and read from any
  language. The Python client in `python/` runs it without sharing code with
  the app.

Other shapes and why they do not fit:
- **One model tool per endpoint:** too many tools for 371 actions, and the
  public and private versions become separate entries.
- **Separate public and private catalogs:** cannot express `both`.
- **An OpenAPI file with extensions:** OpenAPI is centred on endpoints and has
  no place for one action with two bindings.

## Evidence

- **A fresh agent ran a private action (brief 03).**
  - In a new chat (`ae0cb8e1`), the agent was asked to duplicate the Newsletter
    list.
  - It found `contactLists.duplicate`, which is private only, and sent one HTTP
    request with the saved session:
    `POST contacts-api-v2.brevo.com/lists/duplicate`, which returned **201**.
  - It then read the lists again and showed the new one. The new list was also
    checked in Brevo's own Lists page.
  - Replay:
    [`40ada0c7…`](catalog/brevo/replays/40ada0c7-8b0e-445a-a21b-87f9aea45ce6.json).
  - [`REPLAY_REPORT-proof.md`](catalog/brevo/REPLAY_REPORT-proof.md): repeated
    after the resource fix (run
    [`94e61086…`](catalog/brevo/replays/94e61086-3b6b-4974-85b2-48f32c570559.json),
    201). A later private read of the lists returned the new one, so the
    catalog marks the action verified.
- **Replays (brief 04).**
  - [`REPLAY_REPORT.md`](catalog/brevo/REPLAY_REPORT.md): a fresh agent
    repeated 25 of the 28 private and both read actions, one new chat each.
  - [`REPLAY_REPORT-writes.md`](catalog/brevo/REPLAY_REPORT-writes.md): the
    duplicate in this run was accepted (201) but not verified; the proof run
    above verified it.
- **Captures and replays.**
  - Every private action links its captures (`catalog/brevo/captures/`) and
    replays (`catalog/brevo/replays/`).
  - Both keep the request and the shape of the response, not its values.
    `npm run check:secrets` scans them.
- **Repeat the replays with your own account:**
  `npm run replay:suite -- --product brevo`.
  - It runs reads only by default. Add `--writes` for writes, which use
    `mc-test-` names.
  - The suite never runs a delete unattended.

## Configure the model

The agent runs on the Claude API through `@anthropic-ai/sdk`.

- **Credentials:** `ANTHROPIC_API_KEY` in `.env`, or an `ant auth login`
  profile on this machine.
- **Model:** set `MODEL` in `.env`. The default is `claude-opus-5-5`.
- **Amazon Bedrock:** set `CLAUDE_PROVIDER=bedrock` and `AWS_REGION`.
  Credentials come from the AWS chain. This path was not tested live.

## Design and safeguards

- **Our own agent loops:** both agents are the app's own loops over the Messages
  API, with prompt caching: the chat agent, and the explorer used to map Brevo.
  The model only picks the next tool call.
- **Business actions:** each action is a business capability with an input
  schema and one or more public or private bindings. The agent does not need
  every endpoint loaded as a separate model tool.
- **Encrypted secrets:** API keys and browser session data are encrypted in the
  local vault. Captures and replay files are redacted before they are stored.
- **Loopback and approvals:** the API binds to loopback by default. Write
  actions require approval where appropriate.
- **Verified by reads:** verification uses follow-up reads rather than assuming
  that a successful HTTP response proves the change.
- **Single user:** the project is a local prototype. It is not designed to host
  multiple users or to share one server safely across accounts.

## Development checks

```bash
npm test                          # 415 tests
npm run typecheck
npm run check:secrets             # scans catalog/ for keys and the vault's real values
cd python && uv run pytest -q     # 241 tests (needs uv and Python 3.12+)
```

`npm start` builds the production UI and serves the app at
<http://127.0.0.1:5174>.

## Python client

`python/` holds a second program that shares no code with the app. It calls
Brevo using only `catalog/brevo/catalog.json` and the encrypted vault, with
`npm run py -- run|agent|suite|cleanup|discover-js`. A golden file exported from
the TypeScript functions keeps the two in step. See
[python/README.md](python/README.md).

## Docker

`Dockerfile` and `compose.yaml` run the app with Chromium and a virtual display,
published on `127.0.0.1` only. The login window shows inside the page through
noVNC. These files were not re-tested after the final changes; `npm run dev` is
the tested path.

```bash
npm run setup && mkdir -p data
export UID GID=$(id -g)
docker compose up --build    # then open http://127.0.0.1:5174
```

Inside the container, the model needs `ANTHROPIC_API_KEY` in `.env`. An
`ant auth login` profile on the host is not visible to it.

## Assumptions

- **"Sign in" means your own Brevo account.** The app runs on your machine and
  has no accounts of its own.
- **What a private action is:** a call the Brevo web app makes to its internal
  API that the public API does not offer, or offers differently. Those hosts
  accept only the signed-in session cookie, not the API key.
- **Browser identity:** private calls send the user-agent of the browser that
  signed in, because Brevo revokes a session whose cookie arrives from a
  non-browser client.

## Current limitations

- **No new recordings from the UI.** Brevo's private actions come from a
  recording made once. The UI cannot record new ones, so another product starts
  with public actions only.
- **Coverage:** workflows and endpoints that were never discovered are not in
  the catalog.
- **Sessions:** web sessions are not refreshed automatically. Sign in again
  after one expires. Any 403 from a private host reads as an expired session.
- **OAuth** is detected, but public actions cannot run with it.
- **The "verified" mark:** a write counts as verified only when a later read
  of the same resource returns it. The two earlier live duplicate runs (before
  the resource fix) stay unverified; the proof run after the fix is verified
  (see `REPLAY_REPORT-proof.md`). A delete counts when a later read of its id
  answers 404. The cleanup delete of the test list had no such read, so it
  stays unverified.
- **Public coverage:** a fresh agent replayed only 4 of the 339 public actions.
  The rest rely on Brevo's official docs and have not been run.
- **Not replayed by a fresh agent:**
  - `contacts.countMatching`, `contacts.query` and `segments.count`: private
    reads sent as POST.
  - `contacts.updateList` and the private binding of `contacts.createList`:
    the writes run stopped when the Anthropic credit ran out.
  - `contactLists.delete`: the suite never runs a delete unattended.
- **Approvals:** when an approval expires, the agent is told it was declined.

See [NOTES.md](./NOTES.md) for implementation history and measured facts.
