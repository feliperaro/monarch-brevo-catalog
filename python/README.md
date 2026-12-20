# Python catalog client

A separate Python program that calls Brevo using **only** `catalog/brevo/catalog.json`. It shares no code with the
TypeScript app. If the catalog were missing something a caller needs (a header recipe, a CSRF body field, a param
mapping), these runs would fail.

- Public actions use the API key; private actions replay the signed-in web app's requests from the saved session.
- Credentials are read, never written, from the app's encrypted vault (`data/vault.enc`, AES-256-GCM under
  `APP_SECRET` in `.env`). Python never writes `catalog.json`, the vault or `.env`.
- Every call is saved as redacted evidence in `catalog/brevo/replays-python/<runId>.json` (the TS app's replay format
  plus `"runtime": "python"` and `"mode"`), and listed in `catalog/brevo/PYTHON_REPLAY.md`. The answer is stored as its
  shape (keys and value types, `{"email": "<string>"}`), so data Brevo returns is never committed; the agent still reads
  the full answer. Params and the request keep what the agent sent, with secrets and real emails redacted, and the
  agent's last line keeps only its `RESULT:` verdict.

## Setup

```bash
cd python
uv sync
```

What a live run needs:

1. **Brevo connected in the TS app.** Run `npm run setup` and `npm run dev` at the repo root, then open the Connect
   page. Save the API key for public actions, and sign in to the web session for private ones. Run discovery on the
   Catalog page to find the private actions. This creates `data/vault.enc`.
2. **Anthropic credentials**, for `agent`, `suite` and `cleanup`: `ant auth login`, or set `ANTHROPIC_API_KEY`. The
   model is `claude-opus-5-5`; set `MODEL` to override it.

## Commands

Run each command as `uv run brevo-catalog <command>` from `python/`. From the repo root, use `npm run py -- <command>`, which wraps `uv run --project python brevo-catalog`. Variables in the repo's `.env` (`ANTHROPIC_API_KEY`, `MODEL`, `APP_SECRET`) are used unless already set in the environment, as in the TS app:

| Command | What it does |
|---|---|
| `list [--visibility public\|private\|both] [--verb V]` | List catalog actions. |
| `run <action_id> --params JSON [--binding public\|private] [--verify-with READ_ID --verify-params JSON] [--reads-only] [--yes]` | One action, no model. With `--verify-with`, it runs the read afterwards and marks the write verified if the read shows it. Deletes, sends and "other" actions need `--yes`. Exits 0 only when the call succeeded (and was verified, if asked). |
| `agent "<request>" [--reads-only] [--once]` | A fresh agent conversation (our loop, the model picks each step) that sees only the catalog tools (`search_catalog`, `describe_action`, `execute_action`). It asks `[y/N]` before deletes, sends, "other" actions and DELETE requests. The conversation stays open for follow-ups until you enter an empty line; `--once` gives a single turn. |
| `suite [--visibility V] [--limit 40] [--writes] [--actions a,b] [--binding private]` | The `npm run replay:suite` equivalent: a new conversation per action. Reads only (GET) unless `--writes`, which adds create and update. Nothing is approved. |
| `cleanup [--yes-all]` | Finds the successful creates in the Python evidence whose params hold `mc-test-` data or an `@example.com` email, and asks a fresh agent to delete each one and check the delete with a read. You approve each delete, unless you pass `--yes-all`. `user-N@example.com` is skipped, because redaction turns real emails into that form. |

Examples:

```bash
uv run brevo-catalog run contacts.getLists --reads-only
uv run brevo-catalog run contacts.createContact --params '{"email":"mc-test-1@example.com"}' \
  --verify-with contacts.getContactInfo --verify-params '{"identifier":"mc-test-1@example.com"}'
uv run brevo-catalog agent "Create a contact for Eduardo (eduardo@example.com) and add him to the Newsletter list."
```

## Live-run checklist (evidence for reviewers)

Run these from the repo root.

1. `npm run py -- suite --limit 200` runs every read action. Nothing changes in the account.
2. `npm run py -- agent "Create a contact for Eduardo (eduardo@example.com) and add him to the Newsletter list."`
3. Once discovery has found private actions: `npm run py -- run <private write id> --binding private --params … --verify-with <read id> …`
4. `npm run py -- cleanup` deletes the test data, approving each delete. `--yes-all` approves deletes only; any other risky call still asks.
5. `npm run check:secrets` at the repo root, then commit `catalog/brevo/replays-python/` and `PYTHON_REPLAY.md`.

## How it stays in step with the TS app

`npm run export:golden` runs the real TS functions on the shared inputs in `tests/fixtures/golden-cases.ts` and writes
`tests/fixtures/golden.json`. That file covers request building, cookies, input checks and type conversion,
verification, redaction and the vault format. The Python tests compare their results against it. A TS test
(`tests/golden.test.ts`) fails when the file is out of date, so a change on the TS side shows up as a failing test
until the Python side matches.

```bash
uv run pytest -q    # Python tests
```

## Known differences from the TS app

- `search_catalog` uses simple word scoring instead of minisearch, so the ranking differs.
- Input checks cover the JSON Schema keywords and formats the catalog uses. A keyword Ajv knows but the catalog never
  uses (for example `if`/`then`, or the `ipv4` format) is ignored.
- It inherits one TypeScript behaviour as is. Brevo's contact `attributes` schema is a `oneOf` of number, integer,
  string, boolean and array. With Ajv's type conversion, a numeric or boolean value (`30`, `true`) matches several
  branches and is rejected. Text and array attributes work.
