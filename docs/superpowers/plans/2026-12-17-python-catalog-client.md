# Python Catalog Client Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Python package in `python/` that calls Brevo using only `catalog/brevo/catalog.json` (scripted runs, a fresh Claude agent, a replay suite and a cleanup command), with parity tests proving it builds the same requests as the TypeScript executor.

**Architecture:** Plain modules mirroring the TS ones (`request`, `validate`, `execute`, `redact`, `verify`, `agent`). A TS exporter runs the real TS functions over shared cases and writes a golden JSON file; every Python port is tested against that file, and a vitest test fails when the file is stale. Python only reads the catalog and the vault; it writes evidence to `catalog/brevo/replays-python/` and `catalog/brevo/PYTHON_REPLAY.md`.

**Tech Stack:** Python ≥ 3.12 with `uv`; `httpx`, `cryptography`, `jsonschema`, `anthropic`; `pytest`. TS side: existing vitest + tsx.

**Spec:** `docs/superpowers/specs/2026-12-17-python-catalog-client-design.md`

## Global Constraints

- Branch `python-client`. LF line endings in every file (check with `grep -lU $'\r' <files>`; must print nothing).
- No TS backend/web/discovery behaviour changes. TS additions are limited to the golden exporter, its cases, its staleness test, and exporting a `validateParams` helper from `server/exec/executor.ts` (pure refactor, Task 2).
- Python never writes `catalog/brevo/catalog.json`, `data/vault.enc` or `.env`.
- No real secrets in any committed file; fixtures use fake keys only. `npm run check:secrets` passes at the end of every task that writes under `catalog/`.
- Dependencies: runtime `httpx`, `cryptography`, `jsonschema`, `anthropic`; dev `pytest`. No others.
- Model `claude-opus-5-5` (overridable by env `MODEL`), `max_tokens=16000`, `output_config={"effort": "medium"}`, `betas=["server-side-fallback-2026-07-01"]`, `fallbacks="default"`, `cache_control={"type": "ephemeral"}`; check `stop_reason` (`refusal`, `pause_turn`, `max_tokens`, `tool_use`) before using content — same as `server/agent/loop.ts`.
- Approval needed for verb `delete`, `send`, `other`, or binding method `DELETE`. Reads-only lets through only verb `read` with method `GET`; others return error code `BLOCKED`.
- Codes `VALIDATION`, `NOT_CONNECTED`, `BLOCKED` are never recorded as replays.
- Test data: names prefixed `mc-test-`, emails at `example.com`.
- Python test command (from `python/`): `uv run pytest -q`. TS: `npm test`, `npm run typecheck`.

## Review Focus

1. **Cookie on a sibling host:** a session cookie set for `.brevo.com` or `app.brevo.com` and a request to `api.brevo.com` gets exactly the cookies a browser would send. Pinned by golden cookie cases in Task 2 (exact host, dot-domain, path prefix, expired, secure on http).
2. **Non-ASCII and special characters in params** (`Eduardo Peña`, `a b&c=d`, `~*'()`) encode in path, query and form bodies exactly as `encodeURIComponent` / `URLSearchParams` do. Pinned by golden request cases in Task 2, checked in Task 4.
3. **Brevo answers 201/204 with an empty body** (e.g. add contacts to a list): `body` is `None`, the run is ok, and verification still works through a later read. Test in Task 7 and Task 11.
4. **Running from anywhere:** `uv run brevo-catalog …` from `python/` or the repo root finds the repo root (the nearest parent holding `catalog/` and `package.json`). Test in Task 1.
5. **The user declines an approval, or a reply is cut off at max_tokens:** the conversation history stays valid (every `tool_use` gets a `tool_result`) and the next turn works. Tests in Task 11.

---

### Task 1: Python project scaffold, catalog loader, `list` command

**Files:**
- Create: `python/pyproject.toml`, `python/.python-version` (`3.12`), `python/src/brevo_catalog/__init__.py`, `python/src/brevo_catalog/catalog.py`, `python/src/brevo_catalog/cli.py`, `python/tests/test_catalog.py`, `python/README.md` (stub, filled in Task 13)
- Modify: `.gitignore` (add `python/.venv/`, `__pycache__/`, `.pytest_cache/`)

**Interfaces:**
- Produces:
  - `find_root(start: Path | None = None) -> Path` — nearest ancestor (from `start` or cwd) containing both `catalog/` and `package.json`; raises `FileNotFoundError("run inside the monarch-brevo-catalog repo")`.
  - `catalog_dir(root: Path, product: str = "brevo") -> Path`
  - `@dataclass Catalog(product: str, generated_at: str, actions: list[dict])` with `.get(action_id) -> dict | None`, `.counts() -> dict[str, int]` (keys `public`, `private`, `both`).
  - `load_catalog(root: Path, product: str = "brevo") -> Catalog` — actions stay plain dicts with the JSON's camelCase keys.
  - `cli.main(argv: list[str] | None = None, deps: CliDeps | None = None) -> int`; console script `brevo-catalog = "brevo_catalog.cli:entry"` where `entry()` calls `sys.exit(main())`.

- [ ] **Step 1: Create the project** with `uv init --package --lib`-style layout by hand: `pyproject.toml` (name `brevo-catalog`, `requires-python = ">=3.12"`, deps listed in Global Constraints, `[dependency-groups] dev = ["pytest"]`, build backend `hatchling`, `[tool.pytest.ini_options] testpaths = ["tests"]`). Run `cd python && uv sync`. Expected: `.venv` created, `uv.lock` written.

- [ ] **Step 2: Write the failing tests** in `python/tests/test_catalog.py`:

```python
def test_find_root_from_python_dir(): assert (find_root(PY_DIR) / "package.json").exists()
def test_find_root_from_repo_root(): assert find_root(REPO) == REPO
def test_find_root_outside_repo(tmp_path): with pytest.raises(FileNotFoundError): find_root(tmp_path)
def test_load_real_catalog():
    c = load_catalog(REPO); assert c.product == "brevo"; assert len(c.actions) == 336
    assert c.get("contacts.createContact")["verb"] == "create"; assert c.get("nope") is None
    assert sum(c.counts().values()) == 336
def test_list_command(capsys):
    assert main(["list", "--visibility", "public"]) == 0
    assert "contacts.createContact" in capsys.readouterr().out
```

(`PY_DIR = Path(__file__).resolve().parents[1]`, `REPO = PY_DIR.parent`.)

- [ ] **Step 3: Run** `uv run pytest tests/test_catalog.py -q`. Expected: FAIL (ImportError).
- [ ] **Step 4: Implement** `catalog.py` and `cli.py` with `argparse` subcommands; `list [--visibility public|private|both] [--verb V]` prints `id<TAB>visibility<TAB>verb<TAB>name` per action. `CliDeps` is a dataclass of injectable factories (root, vault, http client, anthropic client, input function) filled with defaults when `None` — later tasks add fields.
- [ ] **Step 5: Run** `uv run pytest -q`. Expected: 5 passed.
- [ ] **Step 6: Commit** `feat(python): project scaffold, catalog loader, list command`.

---

### Task 2: TS golden exporter and staleness test

**Files:**
- Create: `tests/fixtures/golden-cases.ts`, `scripts/export-golden.ts`, `tests/golden.test.ts`, `python/tests/fixtures/golden.json` (generated)
- Modify: `package.json` (script `"export:golden": "tsx scripts/export-golden.ts"`)

**Interfaces:**
- Consumes: TS `buildRequest`, `cookieHeaderFor`, `isVerifiedBy`, `redactValue`, `redactHeaders`, `redactUrl`, `expandSecrets`, `scanForSecrets`, `Vault`, and the executor's Ajv setup.
- Produces: `buildGolden(): Promise<Golden>` exported from `scripts/export-golden.ts` (pure apart from a temp vault file), and `python/tests/fixtures/golden.json` with these top-level keys, each a list of `{name, input, expected}`:
  - `requests`: input `{binding, params, apiKey?, storageState?, vault: Record<string,string>}` → expected `{method, url, headers: Record<lowercased name, value>, body: <parsed JSON body | null>, payload: {kind: "json"|"form"|"multipart"|"none", text?: string, entries?: [string,string][]}}`.
  - `cookies`: `{storageState, url, now}` → header string. (Freeze time: pass cookies with `expires` far past / far future, never near now.)
  - `validation`: `{schema, params}` → `{ok: true, params: <coerced>} | {ok: false, message: string}`.
  - `verify`: `{write, read}` → boolean.
  - `redact`: `{fn: "value"|"headers"|"url"|"expand"|"scan", input, known}` → output.
  - `vault`: one case `{keyHex, fileText, expected: Record<string,string>}` written by the real TS `Vault` with a fixed fake key.
- To expose validation without changing behaviour, export the existing `validate` from `server/exec/executor.ts` and make it return `{ params, error }` only if needed by the exporter — preferred: export a new `validateParams(b, params) => { params, error }` that the existing `executeAction` also uses (pure refactor; existing executor tests must stay green).

- [ ] **Step 1: Write the cases** in `tests/fixtures/golden-cases.ts`. Minimum set (each a named case):
  - requests: public apiKey JSON POST with nested body pointer; GET with query array and object query value; path param needing encoding (`Eduardo Peña/1`); `queryTemplate` overridden by a mapped param; `bodyTemplate` with `<placeholder>` strings in objects and arrays; form body with nested object value and `a b&c=d~*'()`; multipart body; private session binding with header recipes of all four `ValueSource` kinds, `bodySecrets`, `urlSecrets` (path and query), cookies for `.brevo.com`; GET with a body (body dropped from payload); missing optional params skipped.
  - cookies: exact host match, dot-domain to subdomain, dot-domain to bare domain, path `/api` vs `/apix`, expired cookie, secure cookie on `http:`, no cookies.
  - validation: required missing; additional property unknown; `"3"` to integer; `"true"` to boolean; `3` to string; `null` to string; oneOf attribute value `"30"` under `attributes`; formats `email`, `date-time`, `date`, `uuid`, `url`, `uri`, `hostname`, `byte`, `int64` each valid and invalid; unknown formats `objectID`, `uuidv4`, `mobile` (any string passes); `minimum`/`maxLength`/`enum`/`pattern` failures.
  - verify: copy the scenarios already in `tests/agent/verify.test.ts` and `tests/pr1-review3-fixes.test.ts` (create by id, create by email, update with/without distinctive value, delete 404, delete targeted empty list, delete untargeted listing, resource mismatch, truncated string body).
  - redact: sensitive header names; sensitive body keys; known value inside strings; Brevo key pattern; JWT; real email pseudonymised, `example.com` kept; URL with sensitive query key and a known value in the path; `expandSecrets` on a storageState JSON with httpOnly, credential-named, token-like and plain cookies and localStorage entries; `scanForSecrets`.
- [ ] **Step 2: Write the failing staleness test** `tests/golden.test.ts`: `expect(JSON.parse(readFileSync("python/tests/fixtures/golden.json","utf8"))).toEqual(await buildGolden())`, excluding the `vault` case's `fileText` (random IV) from the comparison but checking that it decrypts to `expected` with the real TS `Vault`.
- [ ] **Step 3: Run** `npx vitest run tests/golden.test.ts`. Expected: FAIL (file missing).
- [ ] **Step 4: Implement** `scripts/export-golden.ts` (`buildGolden` + a main that writes the file with `JSON.stringify(g, null, 2) + "\n"`). Multipart payload: list the `FormData` entries. Form payload: the exact string. JSON payload: the exact string in `text` plus parsed `body`.
- [ ] **Step 5: Run** `npm run export:golden && npx vitest run tests/golden.test.ts && npm test && npm run typecheck`. Expected: all pass (151 + new).
- [ ] **Step 6: Commit** `test: golden cases exported from the TS executor for the Python port`.

---

### Task 3: Vault and `.env` reader

**Files:**
- Create: `python/src/brevo_catalog/vault.py`, `python/tests/test_vault.py`, `python/tests/conftest.py` (fixture `golden()` loading `tests/fixtures/golden.json`)

**Interfaces:**
- Produces:
  - `load_env(path: Path) -> dict[str, str]` — same parsing as TS `loadEnv` (`KEY=value`, strips surrounding quotes, skips empty values).
  - `app_secret(root: Path) -> bytes` — `os.environ["APP_SECRET"]` first, else `.env`; must be 64 hex chars, else `ValueError("APP_SECRET missing or not 64 hex chars: run npm run setup")`.
  - `class Vault`: `Vault.open(file: Path, key: bytes) -> Vault` (missing file → empty vault), `.get(ref) -> str | None`, `.has(ref) -> bool`, `.values() -> list[str]` (excludes refs ending `:appOrigin`). Decrypt: `AESGCM(key).decrypt(b64(iv), b64(data) + b64(tag), None)`. Wrong key → `ValueError("could not decrypt vault (corrupt file, or APP_SECRET changed?)")`.
  - `vault_path(root) -> Path` = `root / "data" / "vault.enc"`.

- [ ] **Step 1: Failing tests:** golden vault case decrypts to `expected`; wrong key raises; missing file gives empty vault; `values()` drops `brevo:appOrigin`; `app_secret` env override and bad-length error; `load_env` quotes.
- [ ] **Step 2: Run** `uv run pytest tests/test_vault.py -q`. Expected: FAIL (ImportError).
- [ ] **Step 3: Implement** `vault.py`.
- [ ] **Step 4: Run** `uv run pytest -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(python): read the app's encrypted vault`.

---

### Task 4: Session cookies and the request builder

**Files:**
- Create: `python/src/brevo_catalog/jsfmt.py`, `python/src/brevo_catalog/session.py`, `python/src/brevo_catalog/request.py`, `python/tests/test_request.py`

**Interfaces:**
- Produces:
  - `jsfmt.js_string(v) -> str` (JS `String(v)`: `True`→`"true"`, `1.0`→`"1"`, `None`→`"null"`), `jsfmt.js_json(v) -> str` (JS `JSON.stringify`: compact separators, `ensure_ascii=False`, integral floats without `.0`), `jsfmt.encode_uri_component(s) -> str` (`quote(s, safe="-_.!~*'()")`), `jsfmt.url_search_params(pairs: list[tuple[str,str]]) -> str` (WHATWG urlencoded serializer: space → `+`, leaves only `*-._` and alphanumerics unescaped).
  - `session.cookie_header_for(ss: dict, url: str, now: float | None = None) -> str`, `session.cookie_value(ss, name, url) -> str | None`, `session.local_storage_value(ss, origin, key, prefix=None) -> str | None` — same rules as TS (`session.ts`, `executor.ts`).
  - `request.pick_binding(action: dict, prefer: str | None = None) -> dict`
  - `@dataclass BuiltRequest(method: str, url: str, headers: dict[str, str], body: Any, payload: Payload)` with `Payload(kind: Literal["json","form","multipart","none"], text: str | None = None, entries: list[tuple[str,str]] | None = None)`; headers keys lower-cased.
  - `request.build_request(binding: dict, params: dict, *, api_key: str | None, storage_state: dict | None, vault: Vault) -> BuiltRequest` — same steps and order as TS `buildRequest`.

- [ ] **Step 1: Failing tests:** parametrize over `golden["requests"]` (build a `Vault`-like object from the case's `vault` map) and assert `method`, `url`, `headers`, `body`, `payload` equal expected; parametrize over `golden["cookies"]` with `now` passed through. Plus unit tests for `jsfmt` (`js_json({"a":1.0}) == '{"a":1}'`, `encode_uri_component("Peña/1") == "Pe%C3%B1a%2F1"`, `url_search_params([("q","a b~*")]) == "q=a+b%7E*"`).
- [ ] **Step 2: Run** `uv run pytest tests/test_request.py -q`. Expected: FAIL (ImportError).
- [ ] **Step 3: Implement** the three modules. Note JS semantics to keep: `setAt` creates arrays when the next pointer segment is all digits; `~1`/`~0` unescaping; placeholders dropped after URL secrets, before header/body secrets; query values that are objects are JSON-stringified; GET never sends a payload.
- [ ] **Step 4: Run** `uv run pytest -q`. Expected: all golden request and cookie cases pass.
- [ ] **Step 5: Commit** `feat(python): build requests from catalog bindings (golden parity)`.

---

### Task 5: Param validation with Ajv-style coercion

**Files:**
- Create: `python/src/brevo_catalog/validate.py`, `python/tests/test_validate.py`

**Interfaces:**
- Produces: `validate_params(schema: dict, params: dict) -> tuple[dict, str | None]` — returns a coerced deep copy and `None`, or the input copy and an error message. Messages that must match TS exactly: `missing required param "<name>"`, `unknown param "<name>"`, joined with `"; "`. Other failures: any non-empty message.
- Approach: walk schema and data together applying Ajv `coerceTypes: true` scalar rules wherever a node has `type` (to number/integer from numeric strings and booleans; to boolean from `"true"`/`"false"`/`1`/`0`; to string from numbers/booleans/`null`; to null from `""`/`0`/`false`), recursing through `properties`, `additionalProperties`, `items`, and `oneOf`/`anyOf` branches exactly as the golden shows Ajv does. Then validate with `jsonschema.Draft7Validator` and a `FormatChecker` registering own checkers for `email`, `date-time`, `date`, `uuid`, `url`, `uri`, `hostname`, `byte`, `int64` (ajv-formats "full" behaviour as pinned by golden); unknown formats pass.

- [ ] **Step 1: Failing tests:** parametrize over `golden["validation"]`: ok cases assert coerced params equal; failing cases assert error is not `None`, and equals the expected message exactly when it starts with `missing required` or `unknown param`.
- [ ] **Step 2: Run** `uv run pytest tests/test_validate.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement** `validate.py`.
- [ ] **Step 4: Run** `uv run pytest -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(python): validate and coerce params like the TS executor`.

---

### Task 6: Redaction

**Files:**
- Create: `python/src/brevo_catalog/redact.py`, `python/tests/test_redact.py`

**Interfaces:**
- Produces: `REDACTED = "[REDACTED]"`, `expand_secrets(values: list[str]) -> list[str]`, `redact_value(v, known) -> Any`, `redact_headers(h: dict, known) -> dict`, `redact_url(url: str, known) -> str`, `scan_for_secrets(text: str, known) -> list[str]` — regexes and rules copied from `server/catalog/redact.ts` (each call gets a fresh email-pseudonym context, as in TS).

- [ ] **Step 1: Failing tests:** parametrize over `golden["redact"]`, dispatching on `fn`.
- [ ] **Step 2: Run** `uv run pytest tests/test_redact.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement** `redact.py`.
- [ ] **Step 4: Run** `uv run pytest -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(python): redact secrets like the TS app`.

---

### Task 7: Execute an action

**Files:**
- Create: `python/src/brevo_catalog/execute.py`, `python/tests/test_execute.py`

**Interfaces:**
- Consumes: `pick_binding`, `build_request` (Task 4), `validate_params` (Task 5), `expand_secrets`, `redact_headers`, `redact_url`, `redact_value` (Task 6), `Vault` (Task 3).
- Produces:
  - `MAX_RESULT_CHARS = 20_000`, `TIMEOUT_S = 30.0`, `truncate(body) -> tuple[Any, bool]` (same as TS).
  - `@dataclass ExecResult(ok: bool, status: int, binding: str, request: dict, body: Any, truncated: bool, raw_body: Any = None, error: dict | None = None)`; `error = {"code", "message", "details"?}`.
  - `execute_action(action: dict, params: dict, *, vault: Vault, prefer: str | None = None, http: httpx.Client | None = None, login_hosts: Sequence[str] = ()) -> ExecResult` — never raises; same order and messages as TS `executeAction` (validate → credentials → build → redacted request record → send with `follow_redirects=False`, timeout → parse JSON when content-type has `json` or text starts with `[`/`{` → truncate → classify `SESSION_EXPIRED` (private: 401/403, redirect to login host or login-like path, or 2xx `text/html`), `AUTH` (public 401/403), `HTTP`, `NETWORK`).
  - `ExecFn = Callable[[dict, dict, str | None], ExecResult]` and `reads_only(fn: ExecFn) -> ExecFn` (message text as in TS `readsOnly`).

- [ ] **Step 1: Failing tests** using `httpx.Client(transport=httpx.MockTransport(handler))`: VALIDATION for missing required; NOT_CONNECTED without API key / without session; ok JSON body parsed and API key header present on the wire but `[REDACTED]` in `result.request`; 201 with empty body → `ok`, `body is None`; 401 public → AUTH; private 2xx HTML → SESSION_EXPIRED; private 302 to `/login` → SESSION_EXPIRED; 500 → HTTP with details; transport raising `httpx.ConnectError` → NETWORK; 25 000-char body → `truncated` True; `reads_only` blocks a `create` and a `read` bound to POST, lets a GET `read` through.
- [ ] **Step 2: Run** `uv run pytest tests/test_execute.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement** `execute.py`. Multipart: send `entries` as `files=[(k, (None, v))]`; form: `content=text` with the urlencoded header; JSON: `content=text` with `application/json`.
- [ ] **Step 4: Run** `uv run pytest -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(python): execute catalog actions over HTTP`.

---

### Task 8: Write verification

**Files:**
- Create: `python/src/brevo_catalog/verify.py`, `python/tests/test_verify.py`

**Interfaces:**
- Produces: `is_verified_by(write: dict, read: dict) -> bool` — `write = {"params", "resource", "responseBody"?, "verb"?}`, `read = {"body", "resource", "params"?, "status"?}`; rules and regexes copied from `server/agent/verify.ts` (`ID_KEY` is case-sensitive; ids matched only in parsed JSON).

- [ ] **Step 1: Failing tests:** parametrize over `golden["verify"]`.
- [ ] **Step 2: Run** `uv run pytest tests/test_verify.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement** `verify.py`.
- [ ] **Step 4: Run** `uv run pytest -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(python): verify writes with the TS rules`.

---

### Task 9: Evidence records and report

**Files:**
- Create: `python/src/brevo_catalog/evidence.py`, `python/tests/test_evidence.py`

**Interfaces:**
- Consumes: `ExecResult` (Task 7), `redact_value`, `expand_secrets` (Task 6), `truncate` (Task 7), `Catalog` (Task 1).
- Produces:
  - `new_run(action: dict, params: dict, r: ExecResult, *, chat_id: str, mode: Literal["scripted","agent","suite","cleanup"], known: list[str]) -> dict` — ReplayRun shape (`runId` uuid4, `chatId`, `at` ISO UTC with `Z`, `actionId`, `binding`, `freshAgent` = `mode != "scripted"`, `params` redacted, `request`, `response: {status, body}` where body = `truncate(redact_value(raw_body or body))`, `ok`) plus `"runtime": "python"`, `"mode"`.
  - `class EvidenceStore(dir: Path)`: `.save(run: dict) -> None` (writes `<dir>/<runId>.json`, `indent=2`, trailing newline, atomic via temp + `os.replace`), `.list() -> list[dict]` (sorted by `at`).
  - `write_report(store: EvidenceStore, catalog: Catalog, path: Path) -> None` — `PYTHON_REPLAY.md`: title, generated time, totals (runs, actions run, ok, verified writes, private-binding runs), and a table `| Action | Visibility | Verb | Binding | Mode | Result | Verified by | Run |` with run links `replays-python/<runId>.json`; "Verified by" = `verifiedBy.actionId`, `(read)` for ok reads, `-` otherwise.
  - `evidence_dir(root, product="brevo") -> Path` = `catalog/<product>/replays-python`.

- [ ] **Step 1: Failing tests:** `new_run` redacts an `api-key` param and a known vault value in the body, cuts a long body after redaction, sets `runtime`/`mode`; `save` then `list` round-trips; report contains one row per run and the totals line; files end with `\n` and contain no `\r`.
- [ ] **Step 2: Run** `uv run pytest tests/test_evidence.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement** `evidence.py`.
- [ ] **Step 4: Run** `uv run pytest -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(python): evidence records and PYTHON_REPLAY.md`.

---

### Task 10: `run` command (scripted)

**Files:**
- Modify: `python/src/brevo_catalog/cli.py`
- Create: `python/tests/test_cli_run.py`

**Interfaces:**
- Consumes: Tasks 1, 3, 7, 8, 9.
- Produces: `brevo-catalog run <action_id> --params JSON [--binding public|private] [--verify-with READ_ID --verify-params JSON] [--reads-only] [--yes]`. `CliDeps` gains `vault: Callable[[Path], Vault]` and `http: Callable[[], httpx.Client]`.
  - Unknown action → exit 2 with message. Action needing approval (Global Constraints) without `--yes` → exit 2, nothing sent. `--reads-only` wraps exec with `reads_only`.
  - Runs the action, saves evidence (`mode="scripted"`, `chat_id` = a new uuid shared with the verify run); if `--verify-with`, runs the read, saves it, and if `is_verified_by(write, read)` sets `verifiedBy` on the write run and re-saves it. Rewrites `PYTHON_REPLAY.md`.
  - Prints one summary line: `<action_id> [<binding>] ok|failed (<status>)[ — verified by <read_id>]`, plus the error message when failed.
  - Exit 0 only if ok and (no `--verify-with` or verified); else 1.

- [ ] **Step 1: Failing tests** (tmp repo root with a copied mini catalog, fake vault, MockTransport): ok create + verifying read → exit 0, two evidence files, write has `verifiedBy`; verify read lacks the value → exit 1, no `verifiedBy`; delete action without `--yes` → exit 2 and the transport saw no request; `--reads-only` on a create → exit 1, error BLOCKED, no evidence file; VALIDATION → exit 1, no evidence file.
- [ ] **Step 2: Run** `uv run pytest tests/test_cli_run.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `uv run pytest -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(python): scripted run command with verification and evidence`.

---

### Task 11: Python agent and `agent` command

**Files:**
- Create: `python/src/brevo_catalog/agent.py`, `python/tests/test_agent.py`, `python/tests/fakes.py` (fake Anthropic client returning scripted `BetaMessage`-like objects)
- Modify: `python/src/brevo_catalog/cli.py`

**Interfaces:**
- Consumes: Tasks 1, 7, 8, 9.
- Produces:
  - `TOOLS: list[dict]` — `search_catalog`, `describe_action`, `execute_action` with the same names, descriptions and input schemas as `server/agent/tools.ts`.
  - `system_prompt(product: str, counts: dict) -> str` — text of `server/agent/prompt.ts` with "on the Connect page" kept (the user reconnects in the TS app).
  - `search(actions: list[dict], query: str, visibility: str | None = None, limit: int = 8) -> list[dict]` — token scoring over id, name, resource, tags, description (name/id weighted higher); returns `summarize(a)` dicts (`id, name, verb, visibility, resource, description[:180]+"…"`).
  - `describe(action: dict) -> dict` — same shape as TS `describeTool`.
  - `@dataclass Chat(id, product, messages: list, runs: list[dict], writes: list[dict])`, `new_chat(product) -> Chat`.
  - `@dataclass AgentDeps(client, catalog: Catalog, exec: ExecFn, approve: Callable[[dict, dict], bool], emit: Callable[[dict], None], evidence: EvidenceStore, secrets: Callable[[], list[str]], mode: str = "agent")`.
  - `run_turn(chat: Chat, text: str, deps: AgentDeps) -> None` — port of `runAgentTurn`/`runTool`: `MAX_ITERATIONS = 25`; approval rule; NOT_A_REPLAY codes not recorded; evidence saved per run; verification of earlier writes on each read (404 only for deletes); `refusal` → emit error and stop; `pause_turn` → continue; cut-off `tool_use` blocks get error `tool_result`s; tool exceptions become error results. Append `response.content` back as-is (keeps `fallback` and thinking blocks).
  - CLI: `brevo-catalog agent "<request>" [--reads-only] [--once]` — prints agent text, tool calls (`→ execute_action contacts.createContact`), results (`ok 201` / error code), `✓ verified <write> by <read>`; approval prompt `Run <name> (<id>) with <params json>? [y/N] ` via `CliDeps.input`; after a turn, without `--once`, reads the next line from input (`> `), empty line or EOF ends. Rewrites `PYTHON_REPLAY.md` at the end. `CliDeps` gains `anthropic: Callable[[], Any]` defaulting to `anthropic.Anthropic()`.

- [ ] **Step 1: Failing tests** with the fake client:
  - Eduardo flow: search → execute `lists.getLists` → execute `contacts.createContact` → execute `contacts.getContactInfo` (returns the email) → end_turn: two runs ok, the create has `verifiedBy`, a `verified` event emitted, evidence files written with `mode="agent"`.
  - A `delete` call with `approve` returning False: no HTTP request, `tool_result` is_error with "declined", next model call receives valid history (every tool_use id answered).
  - `max_tokens` ending on a `tool_use`: an error `tool_result` is appended; a second `run_turn` on the same chat sends messages whose last assistant tool_use is answered.
  - `refusal` stop → error event, nothing executed.
  - VALIDATION result → no evidence file.
  - `search(catalog.actions, "create contact")` puts `contacts.createContact` in the top 3 (real catalog).
  - Request kwargs to the fake client include `model="claude-opus-5-5"`, `fallbacks="default"`, the beta, `output_config={"effort":"medium"}`.
  - CLI `--once` with input never called after the turn; without it, a second input line starts a second turn on the same chat.
- [ ] **Step 2: Run** `uv run pytest tests/test_agent.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement** `agent.py` and the `agent` subcommand.
- [ ] **Step 4: Run** `uv run pytest -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(python): fresh Claude agent over the catalog`.

---

### Task 12: `suite` and `cleanup` commands

**Files:**
- Modify: `python/src/brevo_catalog/cli.py`, `python/src/brevo_catalog/agent.py` (only if a helper is needed)
- Create: `python/tests/test_suite_cleanup.py`

**Interfaces:**
- Consumes: Tasks 9, 11.
- Produces:
  - `brevo-catalog suite [--visibility V] [--limit N=40] [--writes] [--actions a,b] [--binding public|private]` — selection, ranking, prompt text and approval (`approve` always False) copied from `scripts/replay-suite.ts`; reads-only unless `--writes` (then verbs read/create/update); one new `Chat` per action, `mode="suite"`; prints `[i/n] <id>: ok|failed|not executed[ ✓]`; rewrites `PYTHON_REPLAY.md`. Exit 0 always unless setup fails (it's a report).
  - `brevo-catalog cleanup [--yes-all]` — scans this repo's Python evidence for successful `create` runs (any mode) whose redacted params contain `mc-test-` or an `@example.com` email; for each, starts a fresh agent turn (`mode="cleanup"`): `Delete the <resource> created by run <runId> (params: <json>). Look it up first, delete it, then verify the delete with a read that looks it up.`; approval prompt in the terminal for every delete unless `--yes-all`. Prints a summary of deleted / verified / skipped.

- [ ] **Step 1: Failing tests:** suite selects only `read` actions without `--writes`, a create is BLOCKED by reads-only, each action gets a distinct `chatId`, report written; cleanup finds only `mc-test-`/`example.com` creates (ignores a create with a real-looking name and failed creates), asks approval per delete, a declined approval sends no DELETE.
- [ ] **Step 2: Run** `uv run pytest tests/test_suite_cleanup.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `uv run pytest -q`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(python): replay suite and test-data cleanup`.

---

### Task 13: Docs and final checks

**Files:**
- Modify: `python/README.md`, `README.md` (short "Python client" section linking to `python/README.md`), `NOTES.md` (facts: what was built, parity approach, rulings from the ledger, test counts)

- [ ] **Step 1: Write** `python/README.md`: what it proves, prerequisites (connect Brevo in the TS app → `data/vault.enc`; `.env` `APP_SECRET`; `ant auth login` or `ANTHROPIC_API_KEY` for `agent`/`suite`/`cleanup`), every command with an example, where evidence goes, how parity is tested (`npm run export:golden`), and the live-run checklist from the spec (suite reads → Eduardo → private scripted write → cleanup → `npm run check:secrets` → commit evidence).
- [ ] **Step 2: Run** all checks: `cd python && uv run pytest -q`, then at repo root `npm test`, `npm run typecheck`, `npm run check:secrets`, `npm run build`, and `git diff --name-only main... | xargs grep -lU $'\r'`. Expected: all green, no CRLF files.
- [ ] **Step 3: Commit** `docs: Python client usage, parity and live-run checklist`.

---

## After the plan (needs the user)

Live runs from the spec's "Live runs" section, in order, once the user has connected Brevo (API key + web sign-in + private discovery) and Anthropic credentials. Each produces evidence under `catalog/brevo/replays-python/`; `npm run check:secrets` must pass before the evidence is committed.
