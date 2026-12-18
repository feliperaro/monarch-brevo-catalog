"""Redaction with the same rules as server/catalog/redact.ts: nothing secret reaches an evidence file."""
from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import parse_qsl, urlsplit

from .jsfmt import encode_uri_component, url_search_params

REDACTED = "[REDACTED]"
_SENSITIVE_HEADER = re.compile(r"^(cookie|set-cookie|authorization|proxy-authorization|api-key|x-api-key)$|csrf|xsrf|token|session|auth", re.I)
_SENSITIVE_KEY = re.compile(r"pass(word)?|secret|token|csrf|xsrf|session|api[-_]?key|^auth$|[_-]auth$|^auth[_-]|authorization|credential|cookie", re.I)
_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})")
_EXAMPLE_DOMAIN = re.compile(r"(^|\.)example\.(com|org|net)$", re.I)
_MIN_KNOWN_LEN = 6
_W = "A-Za-z0-9_"  # JS \w is ASCII-only
_PATTERNS: list[tuple[str, re.Pattern]] = [
    ("brevo-api-key", re.compile(r"xkeysib-[a-f0-9]{20,}", re.I)),
    ("brevo-smtp-key", re.compile(r"xsmtpsib-[a-f0-9]{20,}", re.I)),
    ("anthropic-key", re.compile(rf"sk-ant-[{_W}-]{{20,}}")),
    ("jwt", re.compile(rf"eyJ[{_W}-]{{5,}}\.eyJ[{_W}-]{{5,}}\.[{_W}-]{{3,}}")),
    ("bearer", re.compile(rf"Bearer\s+[{_W}.~+/-]{{20,}}")),
]
_PUBLIC_COOKIE = re.compile(r"^(locale|lang|language|i18n|country|currency|timezone|tz|theme|consent|cookie_?consent\w*|optanon\w*|_ga\w*|_gid|_gat\w*|_gcl\w*|_fbp|_hj\w*|ajs_\w+|intercom-\w+)$", re.I | re.ASCII)
_CREDENTIAL_NAME = re.compile(r"(token|auth|session|sess|sid|jwt|secret|key|csrf|xsrf|bearer|access|refresh|cred|passw|signature)", re.I)


def _js_len(s: str) -> int:
    """String#length: UTF-16 code units."""
    return len(s.encode("utf-16-le")) // 2


def _looks_like_token(v: str) -> bool:
    return bool(re.fullmatch(rf"eyJ[{_W}-]+\.[{_W}-]+\.[{_W}-]*", v)) or (
        _js_len(v) >= 20 and not re.search(r"\s", v) and bool(re.search("[A-Za-z]", v)) and bool(re.search(r"\d", v))
    )


class _Ctx:
    def __init__(self, known: list[str]):
        self.known = sorted(dict.fromkeys(known), key=_js_len, reverse=True)  # stable, longest first, like the TS sort
        self.emails: dict[str, str] = {}


def _scrub_string(s: str, ctx: _Ctx) -> str:
    out = s
    for k in ctx.known:
        if _js_len(k) >= _MIN_KNOWN_LEN and k in out:
            out = out.replace(k, REDACTED)
    for _, pat in _PATTERNS:
        out = pat.sub(REDACTED, out)

    def email(m: re.Match) -> str:
        if _EXAMPLE_DOMAIN.search(m.group(1)):
            return m.group(0)
        key = m.group(0).lower()
        if key not in ctx.emails:
            ctx.emails[key] = f"user-{len(ctx.emails) + 1}@example.com"
        return ctx.emails[key]

    return _EMAIL.sub(email, out)


def _walk(v: Any, ctx: _Ctx) -> Any:
    if isinstance(v, str):
        return _scrub_string(v, ctx)
    if isinstance(v, list):
        return [_walk(x, ctx) for x in v]
    if isinstance(v, dict):
        return {k: REDACTED if _SENSITIVE_KEY.search(k) and x is not None and not isinstance(x, (dict, list)) else _walk(x, ctx) for k, x in v.items()}
    return v


def _decode_uri_component(s: str) -> str:
    """decodeURIComponent: raises ValueError on a malformed % sequence or invalid UTF-8, as JS throws URIError."""
    out, buf, i = [], bytearray(), 0
    while i < len(s):
        if s[i] == "%":
            if not re.fullmatch(r"[0-9a-fA-F]{2}", s[i + 1:i + 3]):
                raise ValueError("URI malformed")
            buf.append(int(s[i + 1:i + 3], 16))
            i += 3
            continue
        if buf:
            out.append(buf.decode("utf-8"))  # strict: raises UnicodeDecodeError (a ValueError)
            buf = bytearray()
        out.append(s[i])
        i += 1
    if buf:
        out.append(buf.decode("utf-8"))
    return "".join(out)


def _remove_dot_segments(path: str) -> str:
    out: list[str] = []
    segs = path.split("/")[1:]
    for n, seg in enumerate(segs):
        last = n == len(segs) - 1
        if seg.lower() in (".", "%2e"):
            if last:
                out.append("")
        elif seg.lower() in ("..", ".%2e", "%2e.", "%2e%2e"):
            if out:
                out.pop()
            if last:
                out.append("")
        else:
            out.append(seg)
    return "/" + "/".join(out)


_DEFAULT_PORT = {"http": 80, "https": 443}


def _scrub_url(url: str, ctx: _Ctx) -> str:
    try:
        u = urlsplit(url)
        scheme = u.scheme.lower()
        if scheme not in _DEFAULT_PORT or not u.hostname:
            raise ValueError("not an http(s) URL")
        host = u.hostname.lower()
        host = f"[{host}]" if ":" in host else host
        port = u.port
        netloc = (f"{u.username}{':' + u.password if u.password else ''}@" if u.username else "") + host
        if port is not None and port != _DEFAULT_PORT[scheme]:
            netloc += f":{port}"
        path = _remove_dot_segments(u.path or "/")
        new_path = "/".join(encode_uri_component(p) for p in _scrub_string(_decode_uri_component(path), ctx).split("/"))
        pairs = parse_qsl(u.query, keep_blank_values=True)
        # URLSearchParams#set on a sensitive key: the first occurrence takes [REDACTED], later ones go.
        seen: set[str] = set()
        redacted_pairs: list[tuple[str, str]] = []
        for k, x in pairs:
            if _SENSITIVE_KEY.search(k):
                if k in seen:
                    continue
                seen.add(k)
                redacted_pairs.append((k, REDACTED))
            else:
                redacted_pairs.append((k, x))
        qs = url_search_params([(k, x if x == REDACTED else _scrub_string(x, ctx)) for k, x in redacted_pairs])
        return f"{scheme}://{netloc}{new_path}{'?' + qs if qs else ''}{'#' + u.fragment if u.fragment else ''}"
    except ValueError:
        return _scrub_string(url, ctx)


def contains_secret(s: str, known: list[str]) -> bool:
    return _scrub_string(s, _Ctx(known)) != s


def redact_value(v: Any, known: list[str]) -> Any:
    return _walk(v, _Ctx(known))


def redact_headers(h: dict[str, str], known: list[str]) -> dict[str, str]:
    ctx = _Ctx(known)
    return {k: REDACTED if _SENSITIVE_HEADER.search(k) else _scrub_string(v, ctx) for k, v in h.items()}


def redact_url(url: str, known: list[str]) -> str:
    return _scrub_url(url, _Ctx(known))


def scan_for_secrets(text: str, known: list[str]) -> list[str]:
    found = [name for name, pat in _PATTERNS if pat.search(text)]
    found += [f"known vault value ({_js_len(k)} chars)" for k in known if _js_len(k) >= _MIN_KNOWN_LEN and k in text]
    return found


def expand_secrets(values: list[str]) -> list[str]:
    """Vault values plus the credential-like cookie and localStorage values inside a saved browser session."""
    out: dict[str, None] = {}
    for v in values:
        out[v] = None
        try:
            j = json.loads(v)
        except (ValueError, TypeError):
            continue
        if not isinstance(j, dict):
            continue
        for c in j.get("cookies") or []:
            val, name = c.get("value"), str(c.get("name"))
            if not isinstance(val, str) or _PUBLIC_COOKIE.search(name):
                continue
            if c.get("httpOnly") or _CREDENTIAL_NAME.search(name) or _looks_like_token(val):
                out[val] = None
        for o in j.get("origins") or []:
            for x in o.get("localStorage") or []:
                val = x.get("value")
                if isinstance(val, str) and (_CREDENTIAL_NAME.search(str(x.get("name"))) or _looks_like_token(val)):
                    out[val] = None
    return [s for s in out if _js_len(s) >= _MIN_KNOWN_LEN]
