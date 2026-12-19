"""Execute a catalog action over HTTP and classify the outcome, like executeAction in server/exec/executor.ts. Never raises."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, Callable, Sequence
from urllib.parse import urljoin, urlsplit

import httpx

from .jsfmt import js_json, js_string
from .redact import expand_secrets, redact_headers, redact_url, redact_value
from .request import pick_binding, build_request
from .validate import validate_params
from .vault import Vault

MAX_RESULT_CHARS = 20_000
TIMEOUT_S = 30.0
_LOGIN_PATH = re.compile(r"login|signin|sign-in|auth", re.I)


@dataclass
class ExecResult:
    ok: bool
    status: int
    binding: str
    request: dict
    body: Any  # what the model sees: parsed body cut to MAX_RESULT_CHARS
    truncated: bool
    raw_body: Any = None  # parsed body before cutting, so evidence is redacted by key before it is cut
    error: dict | None = None


ExecFn = Callable[[dict, dict, "str | None"], ExecResult]


def truncate(body: Any) -> tuple[Any, bool]:
    s = body if isinstance(body, str) else js_json(body)
    if not s or len(s) <= MAX_RESULT_CHARS:
        return body, False
    return s[:MAX_RESULT_CHARS] + "…[truncated]", True


def _fail(b: dict, request: dict, code: str, message: str, status: int = 0) -> ExecResult:
    return ExecResult(ok=False, status=status, binding=b["kind"], request=request, body=None, truncated=False, error={"code": code, "message": message})


def execute_action(action: dict, params: dict, *, vault: Vault, prefer: str | None = None, http: httpx.Client | None = None,
                   login_hosts: Sequence[str] = ()) -> ExecResult:
    b = pick_binding(action, prefer)
    known = expand_secrets(vault.values())
    empty_req = {"method": b["method"], "url": f"{b['baseUrl']}{b['pathTemplate']}", "headers": {}}

    params2, invalid = validate_params(b["inputSchema"], params or {})
    if invalid:
        return _fail(b, empty_req, "VALIDATION", f"Invalid params for {action['id']}: {invalid}. Use describe_action to see the input schema; look up ids with a read action instead of guessing.")

    auth = b["auth"]
    api_key = vault.get(auth["ref"]) if auth["type"] == "apiKey" else None
    ss_raw = vault.get(auth["ref"]) if auth["type"] == "session" else None
    if auth["type"] == "apiKey" and not api_key:
        return _fail(b, empty_req, "NOT_CONNECTED", "No API key saved. Add it on the Connect page.")
    if auth["type"] == "session" and not ss_raw:
        return _fail(b, empty_req, "NOT_CONNECTED", "No signed-in session saved. Connect the web session on the Connect page.")

    built = build_request(b, params2, api_key=api_key, storage_state=json.loads(ss_raw) if ss_raw else None, vault=vault)
    request = {"method": b["method"], "url": redact_url(built.url, known), "headers": redact_headers(built.headers, known)}
    if built.body is not None:
        request["body"] = redact_value(built.body, known)

    kwargs: dict[str, Any] = {"headers": built.headers}
    if built.payload.kind == "multipart":
        kwargs["files"] = [(k, (None, v)) for k, v in built.payload.entries or []]
    elif built.payload.kind in ("json", "form"):
        kwargs["content"] = (built.payload.text or "").encode("utf-8")
    own = http is None
    client = http or httpx.Client(timeout=TIMEOUT_S)
    # Only the catalog and the saved session may authenticate a call: drop cookies earlier responses set in the client's jar.
    client.cookies.clear()
    try:
        res = client.request(built.method, built.url, follow_redirects=False, timeout=TIMEOUT_S, **kwargs)
        text = res.text
    except httpx.HTTPError as e:
        return _fail(b, request, "NETWORK", f"Request failed: {e}")
    finally:
        if own:
            client.close()

    ct = res.headers.get("content-type", "")
    parsed: Any = text
    if re.search("json", ct, re.I) or re.match(r"^\s*[\[{]", text):
        try:
            parsed = json.loads(text)
        except ValueError:
            pass
    raw_body = None if text == "" else parsed
    body, truncated = truncate(raw_body)
    out = ExecResult(ok=False, status=res.status_code, binding=b["kind"], request=request, body=body, truncated=truncated, raw_body=raw_body)
    status, is_ok = res.status_code, 200 <= res.status_code < 300

    if b["kind"] == "private":
        loc = res.headers.get("location", "")
        to_login = False
        if 300 <= status < 400 and loc:
            try:
                u = urlsplit(urljoin(built.url, loc))
                to_login = (u.hostname or "") in login_hosts or bool(_LOGIN_PATH.search((u.hostname or "") + (u.path or "/")))
            except ValueError:
                pass
        if status in (401, 403) or to_login or (is_ok and re.search("text/html", ct, re.I)):
            out.body = out.raw_body = None
            out.error = {"code": "SESSION_EXPIRED", "message": "The signed-in session is no longer valid (the app answered with a login page or 401/403). Reconnect the web session on the Connect page, then retry. If it still fails after reconnecting, run discovery again on the Catalog page so this request's tokens are captured again."}
            return out
    elif status in (401, 403):
        if isinstance(parsed, (dict, list)):
            msg = parsed.get("message") if isinstance(parsed, dict) else None
            server_msg = js_json(parsed) if msg is None else js_string(msg)  # parsed.message ?? JSON.stringify(parsed)
        else:
            server_msg = str(text)[:300]
        out.error = {"code": "AUTH", "message": auth_message(status, str(server_msg))}
        return out
    if not is_ok:
        out.error = {"code": "HTTP", "message": f"HTTP {status}", "details": body}
        return out
    out.ok = True
    return out


def reads_only(fn: ExecFn) -> ExecFn:
    """Only read actions sent as GET reach the product (a private 'read' that POSTs could still change data)."""
    def guarded(a: dict, p: dict, prefer: str | None = None) -> ExecResult:
        b = pick_binding(a, prefer)
        if a["verb"] == "read" and b["method"] == "GET":
            return fn(a, p, prefer)
        return _fail(b, {"method": b["method"], "url": f"{b['baseUrl']}{b['pathTemplate']}", "headers": {}}, "BLOCKED",
                     f"This run is reads-only, so {a['id']} ({a['verb']}, {b['method']}) was not run. Use read actions only; if an input can't be found with reads, say so.")
    return guarded


# Codes for calls that never reached the product: reported, not recorded as replays.
NOT_A_REPLAY = frozenset({"VALIDATION", "NOT_CONNECTED", "BLOCKED"})


def needs_approval(action: dict, prefer: str | None = None) -> bool:
    """Same rule as the TS agent: deletes, sends, unclear verbs, and anything sent as DELETE ask first."""
    return action["verb"] in ("delete", "send", "other") or pick_binding(action, prefer)["method"] == "DELETE"


def auth_message(status: int, server_msg: str) -> str:
    """Same wording as server/exec/executor.ts authMessage: an unrecognised-IP refusal becomes one plain instruction."""
    import re
    m = re.search(r"unrecogni[sz]ed IP(?: address)?\s+([0-9a-f:.]+[0-9a-f])", server_msg, re.I)
    if m:
        link = re.search(r"https?://\S+", server_msg)
        where = f"at {link.group(0).rstrip('.,')}" if link else "in the product's security settings (authorised IPs)"
        return (f"Blocked: unrecognised IP address {m.group(1)}. This machine's IP isn't on the account's authorised list yet. "
                f"Approve it {where} (or turn IP blocking off there), then try again.")
    return f"The API key was rejected ({status}): {server_msg.rstrip('.')}. Paste a new key on the Connect page."
