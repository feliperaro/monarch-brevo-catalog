"""JavaScript formatting rules the TS executor relies on (String(), JSON.stringify, encodeURIComponent, URLSearchParams),
so the Python client sends byte-identical requests."""
from __future__ import annotations

import json
import math
from decimal import Decimal
from typing import Any
from urllib.parse import quote


def js_number(v: float | int) -> str:
    """JS Number#toString: shortest round-trip digits, positional between 1e-6 and 1e21, else exponent like 1e+21 / 1e-7."""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    if math.isnan(v) or math.isinf(v):
        return "NaN" if math.isnan(v) else ("Infinity" if v > 0 else "-Infinity")
    if v == 0:
        return "0"
    if 1e-6 <= abs(v) < 1e21:
        if v.is_integer():
            return str(int(v))
        s = format(Decimal(repr(v)), "f")
        return s.rstrip("0").rstrip(".") if "." in s else s
    mant, exp = repr(v).split("e")
    mant = mant.rstrip("0").rstrip(".") if "." in mant else mant
    sign = "-" if exp.startswith("-") else "+"
    return f"{mant}e{sign}{exp.lstrip('+-').lstrip('0') or '0'}"


def js_json(v: Any) -> str:
    """JSON.stringify(v) for JSON-shaped values (dict order kept)."""
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        if isinstance(v, float) and (math.isnan(v) or math.isinf(v)):
            return "null"
        return js_number(v)
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, (list, tuple)):
        return "[" + ",".join(js_json(x) for x in v) + "]"
    if isinstance(v, dict):
        return "{" + ",".join(f"{json.dumps(str(k), ensure_ascii=False)}:{js_json(x)}" for k, x in v.items()) + "}"
    raise TypeError(f"not JSON-serialisable: {type(v).__name__}")


def js_string(v: Any) -> str:
    """String(v) for JSON-shaped scalars."""
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return js_number(v)
    return str(v)


def encode_uri_component(s: str) -> str:
    return quote(s, safe="!*'()")  # quote() also keeps A-Z a-z 0-9 _ . - ~, as encodeURIComponent does


_FORM_SAFE = frozenset(b"*-._0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz")


def _form_encode(s: str) -> str:
    out = []
    for b in s.encode("utf-8"):
        out.append("+" if b == 0x20 else chr(b) if b in _FORM_SAFE else f"%{b:02X}")
    return "".join(out)


def url_search_params(pairs: list[tuple[str, str]]) -> str:
    """URLSearchParams#toString (WHATWG application/x-www-form-urlencoded serializer)."""
    return "&".join(f"{_form_encode(k)}={_form_encode(v)}" for k, v in pairs)
