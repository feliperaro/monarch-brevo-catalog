"""Write verification with the rules of server/agent/verify.ts: a write counts as verified only when a later read of the
same resource shows it happened."""
from __future__ import annotations

import re
from typing import Any

from .jsfmt import js_json, js_string

_PLACEHOLDER = re.compile(r"^<[^<>]+>$")
_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[a-z]{2,}$", re.I)
# id, ID, uuid, contactId, list_id, _id ... but not words that merely end in "id" (paid, valid). Case-sensitive on purpose.
_ID_KEY = re.compile(r"^(_?id|ID|Id|uuid|UUID|identifier|[a-z][a-zA-Z0-9]*(Id|ID|Uuid)|[a-zA-Z][a-zA-Z0-9]*_(id|uuid))$")
_MISSING: Any = object()


def _is_obj(v: Any) -> bool:
    return isinstance(v, (dict, list))


def _values(v: Any) -> list:
    return list(v.values()) if isinstance(v, dict) else list(v)


def _needles(v: Any, out: list[str] | None = None) -> list[str]:
    """Strings a later read could only contain if the write happened: emails, mc-test- data, free text or long values."""
    out = [] if out is None else out
    if isinstance(v, str):
        s = v.strip()
        if not _PLACEHOLDER.match(s) and (_EMAIL.match(s) or re.search("mc-test", s, re.I) or (len(s) >= 6 and re.search(r"\s", s)) or (len(s) >= 12 and not re.fullmatch(r"\d+", s))):
            out.append(s.lower())
    elif _is_obj(v):
        for x in _values(v):
            _needles(x, out)
    return out


def _ids(v: Any, out: set[str] | None = None, depth: int = 0) -> set[str]:
    """Values of id-like keys anywhere in a JSON value."""
    out = set() if out is None else out
    if depth > 8:
        return out
    if isinstance(v, list):
        for x in v:
            _ids(x, out, depth + 1)
    elif isinstance(v, dict):
        for k, x in v.items():
            is_num = isinstance(x, (int, float)) and not isinstance(x, bool)
            if _ID_KEY.match(k) and (is_num or (isinstance(x, str) and len(x) >= 2)):
                out.add(js_string(x))
            else:
                _ids(x, out, depth + 1)
    return out


def _text(v: Any) -> str:
    return (v if isinstance(v, str) else js_json("" if v is None or v is _MISSING else v)).lower()


def _asked_values(v: Any, out: set[str] | None = None) -> set[str]:
    out = set() if out is None else out
    if v is None or v is _MISSING:
        return out
    if not _is_obj(v):
        out.add(js_string(v).lower())
    else:
        for x in _values(v):
            _asked_values(x, out)
    return out


def _has_array(v: Any, depth: int = 0) -> bool:
    return isinstance(v, list) or (depth < 3 and isinstance(v, dict) and any(_has_array(x, depth + 1) for x in v.values()))


def _in_arrays(v: Any, id_set: set[str], values: list[str], depth: int = 0) -> bool:
    if depth > 8 or not _is_obj(v):
        return False
    if isinstance(v, list):
        return any(bool(_ids(x) & id_set) or any(n in _text(x) for n in values) or _in_arrays(x, id_set, values, depth + 1) for x in v)
    return any(_in_arrays(x, id_set, values, depth + 1) for x in v.values())


def _is_empty(v: Any) -> bool:
    return v is None or v is _MISSING or v == "" or (_is_obj(v) and len(v) == 0)


def _ok_status(status: Any) -> bool:
    return status is _MISSING or (status is not None and 200 <= status < 300)


def _delete_verified(w: dict, r: dict) -> bool:
    id_set = _ids(w.get("params"))
    values = _needles(w.get("params"))
    asked = _asked_values(r.get("params", _MISSING))
    targeted = any(x.lower() in asked for x in id_set) or any(n in asked for n in values)
    if not targeted:
        return False
    status = r.get("status", _MISSING)
    if status == 404:
        return True
    if not _ok_status(status):
        return False
    body = r.get("body")
    if isinstance(body, str):
        return False  # cut-off text: cannot tell
    if _is_empty(body):
        return True
    return not _in_arrays(body, id_set, values) if _has_array(body) else False  # a single object back means it still exists


def is_verified_by(write: dict, read: dict) -> bool:
    """write = {params, resource, responseBody?, verb?}; read = {body, resource, params?, status?}."""
    if write["resource"].lower() != read["resource"].lower():
        return False
    if write.get("verb") == "delete":
        return _delete_verified(write, read)
    if not _ok_status(read.get("status", _MISSING)):
        return False
    asked = _text(read.get("params", _MISSING))
    hay = _text(read.get("body"))
    value_seen = any(n in hay and n not in asked for n in _needles(write.get("params")))
    if write.get("verb") == "update":
        return value_seen
    body = read.get("body")
    if not isinstance(body, str):
        seen = _ids(body)
        if _ids(write.get("responseBody")) & seen:
            return True
    return value_seen
