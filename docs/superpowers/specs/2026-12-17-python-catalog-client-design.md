# Python catalog client — design

Branch `python-client` (off `build`). Status: draft for approval (builder check done; answers folded in).

## Intent

Extra proof for the Monarch reviewers that the catalog stands on its own: a separate Python program, sharing **no code**
with the TypeScript app, reads `catalog/brevo/catalog.json` and calls Brevo with it — public actions with the API key,
private actions with the signed-in web session — and checks each write with a follow-up read. A fresh Python agent
(Claude through the Anthropic Python SDK) does the same from plain-language requests such as the brief's Eduardo prompt.

If the catalog were missing anything a caller needs (a header recipe, a body secret, a param mapping), this is where it
would show.

## Goals

1. **Library** `brevo_catalog` (in `python/`): load a catalog, pick a binding, validate params, build the HTTP request,
   send it, classify the outcome — with the same rules as `server/exec/executor.ts`.
2. **Scripted run** (`brevo-catalog run`): one named action with given params, an optional verification read, and a
   redacted evidence record. No model involved.
3. **Python agent** (`brevo-catalog agent "<request>"`): a fresh conversation per invocation that stays open in the
   terminal for follow-ups (so "no Newsletter list — create one?" can be answered); `--once` for a single turn. Catalog
   tools only, approval in the terminal for risky calls, verification of writes, evidence for every call.
3b. **Python replay suite** (`brevo-catalog suite`): a fresh agent per selected action, like `npm run replay:suite`;
   reads only by default, `--writes` adds create/update.
4. **Parity tests** proving the Python request builder produces the same requests as the TypeScript one.
5. **Report** `catalog/brevo/PYTHON_REPLAY.md` listing every Python run: action, binding, ok, verified, scripted or agent.

## Non-goals

- No changes to the TypeScript backend, web UI or discovery. The backend stays TypeScript.
- Python never writes `catalog.json` or the vault. It only reads them. (One writer per file; the TS app owns both.)
- No discovery, capture or login in Python. Private actions come from the TS discovery run.

## Anti-goals

- Any password, API key, cookie or token in the repo, evidence or report.
- Python silently building a different request than TypeScript for the same action (the parity tests exist to stop this).
- A Python write reaching Brevo without the same approval rules the TS agent applies.

## Constraints

- Python ≥ 3.12 (3.14 installed), managed with `uv`; project in `python/` with its own `pyproject.toml` and `uv.lock`.
- Dependencies: `httpx`, `cryptography`, `jsonschema`, `anthropic`; dev: `pytest`. Nothing else without a reason.
- LF line endings (repo `.gitattributes`).
- Credentials, read-only, from the repo root: `APP_SECRET` from `.env` (64 hex chars) and `data/vault.enc`
  (`{iv, tag, data}` base64, AES-256-GCM, plaintext is a JSON map of ref → value). Anthropic: `ant auth login` or
  `ANTHROPIC_API_KEY`.
- Model `claude-opus-5-5`, adaptive thinking, server-side fallbacks (`fallbacks: "default"`, beta
  `server-side-fallback-2026-07-01`); check `stop_reason` (incl. `refusal`) before reading content.
- `npm run check:secrets` already walks all of `catalog/`, so Python evidence under `catalog/brevo/` is scanned.

## Approaches considered

- **A. Python client that reads the catalog (chosen).** Independent runtime; proves the catalog is self-sufficient.
  Cost: request-building rules exist twice, so parity tests are required.
- B. Python client over the running TS server: little code, proves nothing about the catalog. Rejected.
- C. Generated SDK (one function per action): lots of code and a regen step; private bindings with session secrets fit
  badly. Rejected.

The user asked for both a scripted run and an agent on top of A.

## Design

### Library modules (`python/src/brevo_catalog/`)

| Module | Mirrors | Responsibility |
|---|---|---|
| `catalog.py` | `schema.ts`, `store.load` | Load + light-validate `catalog.json` into dataclasses / dicts; find action by id. |
| `vault.py` | `vault.ts` (read path) | Read `.env` `APP_SECRET`, decrypt `data/vault.enc`, `get(ref)`, `values()` (excluding `:appOrigin`). |
| `session.py` | `cookieHeaderFor`, cookie/localStorage lookup | Cookie header for a URL from Playwright storage state (domain, path, expiry, secure rules). |
| `request.py` | `buildRequest`, `pickBinding` | Path/query/body mapping, `queryTemplate`, `bodyTemplate`, placeholder dropping, url/body/header secrets, json/form/multipart. |
| `execute.py` | `executeAction` | Validate (jsonschema **plus Ajv-style type coercion** — `"3"`→3, `"true"`→true, applied to the params before building — and own small checkers for `email`, `date-time`, `date`, `uuid`, `uri`, matching ajv-formats), credential checks, send with httpx (no redirects, timeout), classify: `VALIDATION`, `NOT_CONNECTED`, `AUTH`, `SESSION_EXPIRED`, `HTTP`, `NETWORK`. |
| `redact.py` | `redact.ts` | Redact known vault values (and their expansions) and sensitive keys in headers, URL, bodies before anything is stored. |
| `verify.py` | `verify.ts` | Same rules: create/send/other need new id in parsed JSON or a distinctive value not asked for; update needs a distinctive new value; delete needs a targeted lookup answering 404 / empty / arrays without the item; same-resource rule. |
| `evidence.py` | `saveReplay` | Write `catalog/brevo/replays-python/<runId>.json` (ReplayRun shape + `"runtime": "python"`, `"mode": "scripted"|"agent"`), regenerate `PYTHON_REPLAY.md`. |
| `agent.py` | `agent/loop.ts`, `tools.ts` | Manual tool loop; tools `search_catalog`, `describe_action`, `execute_action` with the TS tools' names and shapes. |
| `cli.py` | — | `run`, `agent`, `list` subcommands. |

### Safety rules (same as TS)

- Approval required for verb `delete`/`send`/`other` or method `DELETE`: the agent asks `[y/N]` in the terminal;
  `run` requires `--yes`.
- `--reads-only` (both commands): only verb `read` **and** method `GET` reach Brevo; anything else is refused before the
  request is sent, as `BLOCKED`.
- Test data uses the `mc-test-` prefix and `@example.com` emails (agent system prompt says so).

### Parity tests

A TS script (`scripts/export-request-golden.ts`) runs the real `buildRequest` over fixture bindings (public apiKey,
private session with cookie / localStorage / vault header recipes, body and URL secrets, form, multipart, query arrays,
placeholders) and writes `python/tests/fixtures/request-golden.json` (fake credentials only). A pytest test feeds the
same fixtures to `request.py` and asserts identical method, URL, headers and body. A vitest test fails if the golden
file is stale. Same approach for **validation** (params → coerced params or error, run through the real Ajv setup) and
for `verify` cases (shared JSON table of write/read evidence → expected verdict).

### Commands

```
cd python
uv run brevo-catalog list [--visibility private]
uv run brevo-catalog run <action_id> --params '{"email":"mc-test-1@example.com"}' [--binding private]
    [--verify-with <read_action_id> --verify-params '{...}'] [--reads-only] [--yes]
uv run brevo-catalog agent "Create a contact for Eduardo (eduardo@example.com) and add him to the Newsletter list." [--reads-only] [--once]
uv run brevo-catalog suite [--visibility private] [--limit N] [--writes] [--actions id1,id2] [--binding private]
uv run brevo-catalog cleanup        # finds mc-test- / @example.com data created by Python runs, deletes each after [y/N]
```

Exit code 0 only if the call succeeded (and, with `--verify-with`, verified).

## Live runs (the evidence for reviewers) — decided by the user

Prerequisite: the user connects Brevo in the TS app (API key on the Connect page, web sign-in, private discovery), which
creates `data/vault.enc`. This checkout has no `data/` yet.

1. `suite` over all read actions (reads only — nothing changes in the account).
2. `agent` with the Eduardo prompt (writes allowed; contact and list verified by reads).
3. Scripted `run` of at least one private write action with `--verify-with`, once discovery has found private actions.
4. `cleanup`: delete the `mc-test-` / `@example.com` data created above, each delete approved in the terminal and
   verified (doubles as delete-verification evidence). Eduardo's contact uses `eduardo@example.com`, so it is cleaned too.

All runs land in `replays-python/` and `PYTHON_REPLAY.md`; `npm run check:secrets` must pass before committing them.

## Known gap to state up front

The current catalog has **0 private actions** (private discovery needs the user's Brevo login). Until that run, the
private code path is proven only by the parity tests and fixtures; live private evidence comes after discovery.

## Left to the builder

Internal data types, file layout under `python/tests/`, CLI argument parser, how the keyword search ranks (simple
token scoring is fine; it needn't match minisearch), wording of terminal prompts.
