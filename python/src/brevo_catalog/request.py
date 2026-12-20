"""Build the HTTP request for a catalog binding: the same steps, in the same order, as buildRequest in server/exec/executor.ts."""
from __future__ import annotations

import copy
import re
from dataclasses import dataclass
from typing import Any, Literal

from .jsfmt import encode_uri_component, js_json, js_string, url_search_params
from .session import cookie_header_for, cookie_value, local_storage_value

_UNSET: Any = object()
_PLACEHOLDER = re.compile(r"^<[^<>]+>$")


@dataclass
class Payload:
    kind: Literal["json", "form", "multipart", "none"]
    text: str | None = None
    entries: list[tuple[str, str]] | None = None


@dataclass
class BuiltRequest:
    method: str
    url: str
    headers: dict[str, str]  # names lower-cased
    body: Any  # the body object sent (after secrets), None when there is none
    payload: Payload


def pick_binding(action: dict, prefer: str | None = None) -> dict:
    b = action["bindings"]
    return next((x for x in b if x["kind"] == prefer), None) or next((x for x in b if x["kind"] == "public"), None) or b[0]


def _set_at(obj: Any, pointer: str, value: Any) -> Any:
    parts = [p.replace("~1", "/").replace("~0", "~") for p in pointer.split("/") if p]
    if not parts:
        return value

    def get(cur: Any, k: str) -> Any:
        if isinstance(cur, list):
            return cur[int(k)] if k.isdigit() and int(k) < len(cur) else _UNSET
        return cur.get(k, _UNSET)

    def put(cur: Any, k: str, v: Any) -> None:
        if isinstance(cur, list):
            i = int(k)
            cur.extend([None] * (i + 1 - len(cur)))
            cur[i] = v
        else:
            cur[k] = v

    cur = obj
    for i in range(len(parts) - 1):
        nxt = get(cur, parts[i])
        if nxt is _UNSET or not isinstance(nxt, (dict, list)):
            nxt = [] if re.fullmatch(r"\d+", parts[i + 1]) else {}
            put(cur, parts[i], nxt)
        cur = nxt
    put(cur, parts[-1], value)
    return obj


def _is_placeholder(x: Any) -> bool:
    return isinstance(x, str) and bool(_PLACEHOLDER.match(x))


def _drop_placeholders(v: Any) -> Any:
    if isinstance(v, list):
        return [_drop_placeholders(x) for x in v if not _is_placeholder(x)]
    if isinstance(v, dict):
        return {k: _drop_placeholders(x) for k, x in v.items() if not _is_placeholder(x)}
    return v


def _resolve(source: dict, storage_state: dict | None, vault: Any, url: str) -> str | None:
    kind = source["kind"]
    if kind == "static":
        return source["value"]
    if kind == "cookie":
        return cookie_value(storage_state, source["cookie"], url)
    if kind == "localStorage":
        return local_storage_value(storage_state, source["origin"], source["key"], source.get("prefix"))
    if kind == "vault":
        return vault.get(source["ref"])
    return None


def _search_params_set(query: list[tuple[str, str]], key: str, value: str) -> list[tuple[str, str]]:
    """URLSearchParams#set: the first pair with this key takes the value, later ones go; appended when absent."""
    out, found = [], False
    for k, x in query:
        if k != key:
            out.append((k, x))
        elif not found:
            out.append((k, value))
            found = True
    return out if found else [*out, (key, value)]


def _query_value(x: Any) -> str:
    return js_json(x) if x is None or isinstance(x, (dict, list)) else js_string(x)


def build_request(binding: dict, params: dict, *, api_key: str | None, storage_state: dict | None, vault: Any) -> BuiltRequest:
    b = binding
    path: str = b["pathTemplate"]
    query: list[tuple[str, str]] = list((b.get("queryTemplate") or {}).items())
    body: Any = copy.deepcopy(b["bodyTemplate"]) if "bodyTemplate" in b else _UNSET
    for m in b["params"]:
        if m["name"] not in params:
            continue
        v = params[m["name"]]
        if m["in"] == "path":
            path = path.replace("{" + m["pointer"] + "}", encode_uri_component(js_string(v)), 1)
        elif m["in"] == "query":
            query = [(k, x) for k, x in query if k != m["pointer"]]
            query += [(m["pointer"], _query_value(x)) for x in (v if isinstance(v, list) else [v])]
        else:
            body = _set_at({} if body is _UNSET or body is None else body, m["pointer"], copy.deepcopy(v))
    session = b["auth"]["type"] == "session"
    # Session values captured in the path or query are rebuilt from the session, never stored in the catalog.
    if session:
        for s in b.get("urlSecrets") or []:
            v = _resolve(s["source"], storage_state, vault, f"{b['baseUrl']}{path}")
            if v is None:
                continue
            if s["in"] == "path":
                path = path.replace("{" + s["key"] + "}", encode_uri_component(v), 1)
            else:
                query = _search_params_set(query, s["key"], v)
    if body is not _UNSET:
        body = _drop_placeholders(body)
    qs = url_search_params(query)
    url = b["baseUrl"].removesuffix("/") + path + (("&" if "?" in path else "?") + qs if qs else "")

    headers: dict[str, str] = {}
    if b["auth"]["type"] == "apiKey":
        headers[b["auth"]["header"].lower()] = api_key or ""
        headers["accept"] = "application/json"
    else:
        for r in b["auth"]["headers"]:
            v = _resolve(r["source"], storage_state, vault, url)
            if v is not None:
                headers[r["name"].lower()] = v
        cookie = cookie_header_for(storage_state, url) if storage_state else ""
        if cookie:
            headers["cookie"] = cookie
        # The signed-in browser's identity: a session cookie sent as a script makes Brevo revoke the whole session.
        ident = (storage_state or {}).get("identity") or {}
        if ident.get("userAgent"):
            headers["user-agent"] = ident["userAgent"]
            if ident.get("platform"):
                headers["sec-ch-ua-platform"] = f'"{ident["platform"]}"'
            headers["sec-fetch-site"] = "same-site"
            headers["sec-fetch-mode"] = "cors"
            headers["sec-fetch-dest"] = "empty"
        # Secret body fields (CSRF tokens...) are rebuilt from the session, never stored in the catalog.
        for s in b.get("bodySecrets") or []:
            v = _resolve(s["source"], storage_state, vault, url)
            if v is not None:
                body = _set_at({} if body is _UNSET or body is None else body, s["pointer"], v)

    payload = Payload("none")
    if body is not _UNSET and b["method"] != "GET":
        ct = b.get("contentType")
        if ct in ("form", "multipart") and isinstance(body, (dict, list)):
            items = body.items() if isinstance(body, dict) else ((str(i), x) for i, x in enumerate(body))
            entries = [(k, js_json(x) if x is None or isinstance(x, (dict, list)) else js_string(x)) for k, x in items]
            if ct == "multipart":
                payload = Payload("multipart", entries=entries)
                headers.pop("content-type", None)
            else:
                payload = Payload("form", text=url_search_params(entries))
                headers["content-type"] = "application/x-www-form-urlencoded"
        else:
            payload = Payload("json", text=js_json(body))
            headers["content-type"] = "application/json"
    return BuiltRequest(method=b["method"], url=url, headers=headers, body=None if body is _UNSET else body, payload=payload)
