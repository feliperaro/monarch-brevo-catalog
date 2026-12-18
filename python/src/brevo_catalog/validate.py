"""Param validation that behaves like the TS executor's Ajv setup (allErrors, coerceTypes: true, ajv-formats "full").

Ajv converts values in place while it validates ("3" -> 3 for an integer), keyword by keyword, so conversion and
validation happen in one walk here too. Behaviour pinned by python/tests/fixtures/golden.json (exported from Ajv):
- keyword order per schema: const, enum, not, anyOf, oneOf, allOf; then number, string, array and object keywords;
- oneOf stops at the second passing branch; anyOf at the first; a failing branch keeps the values it converted;
- formats Ajv does not know pass; the ones the catalog uses are implemented below.
"""
from __future__ import annotations

import copy
import math
import re
from typing import Any

from .jsfmt import js_number, js_string

# ---- JS value helpers -------------------------------------------------------------------------------------------

def _is_num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _js_type(v: Any) -> str:
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "boolean"
    if _is_num(v):
        return "number"
    if isinstance(v, str):
        return "string"
    if isinstance(v, list):
        return "array"
    return "object"


_DEC = re.compile(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?")


def _to_number(s: str) -> float | int | None:
    """JS Number(s) for a non-empty string; None for NaN."""
    t = s.strip()
    if t == "":
        return 0
    m = re.fullmatch(r"0([xXbBoO])([0-9a-fA-F]+)", t)
    if m:
        try:
            return int(m.group(2), {"x": 16, "b": 2, "o": 8}[m.group(1).lower()])
        except ValueError:
            return None
    if t in ("Infinity", "+Infinity", "-Infinity"):
        return -math.inf if t.startswith("-") else math.inf
    if not _DEC.fullmatch(t):
        return None
    f = float(t)
    return int(f) if f.is_integer() and abs(f) < 2**53 else f


def _js_equal(a: Any, b: Any) -> bool:
    if _js_type(a) != _js_type(b):
        return False
    if isinstance(a, list):
        return len(a) == len(b) and all(_js_equal(x, y) for x, y in zip(a, b))
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(_js_equal(a[k], b[k]) for k in a)
    return a == b


def js_regex(pattern: str, flags: int = 0) -> re.Pattern:
    """Compile a JS regex source for Python: `$` outside a character class means end of input, as in JS without /m."""
    out, i, in_class = [], 0, False
    while i < len(pattern):
        c = pattern[i]
        if c == "\\" and i + 1 < len(pattern):
            out.append(pattern[i:i + 2])
            i += 2
            continue
        if c == "[":
            in_class = True
        elif c == "]":
            in_class = False
        elif c == "$" and not in_class:
            c = r"\Z"
        out.append(c)
        i += 1
    return re.compile("".join(out), flags)


# ---- formats (ajv-formats 3, "full" mode) -----------------------------------------------------------------------

_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]


def _date(s: str) -> bool:
    m = re.fullmatch(r"(\d\d\d\d)-(\d\d)-(\d\d)", s)
    if not m:
        return False
    y, mo, d = (int(x) for x in m.groups())
    leap = y % 4 == 0 and (y % 100 != 0 or y % 400 == 0)
    return 1 <= mo <= 12 and 1 <= d <= (29 if mo == 2 and leap else _DAYS[mo])


def _time(s: str, strict_tz: bool = True) -> bool:
    m = re.fullmatch(r"(\d\d):(\d\d):(\d\d(?:\.\d+)?)(z|([+-])(\d\d)(?::?(\d\d))?)?", s, re.I)
    if not m:
        return False
    hr, mn, sec = int(m.group(1)), int(m.group(2)), float(m.group(3))
    tz, sign = m.group(4), -1 if m.group(5) == "-" else 1
    tz_h, tz_m = int(m.group(6) or 0), int(m.group(7) or 0)
    if tz_h > 23 or tz_m > 59 or (strict_tz and not tz):
        return False
    if hr <= 23 and mn <= 59 and sec < 60:
        return True
    utc_min = mn - tz_m * sign
    utc_hr = hr - tz_h * sign - (1 if utc_min < 0 else 0)
    return utc_hr in (23, -1) and utc_min in (59, -1) and sec < 61


def _date_time(s: str) -> bool:
    parts = re.split(r"t|\s", s, flags=re.I)
    return len(parts) == 2 and _date(parts[0]) and _time(parts[1], True)


_URI = js_regex(
    r"^(?:[a-z][a-z0-9+\-.]*:)(?:\/?\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:(?:[0-9a-f]{1,4}:){6}|::(?:[0-9a-f]{1,4}:){5}|(?:[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){4}|(?:(?:[0-9a-f]{1,4}:){0,1}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){3}|(?:(?:[0-9a-f]{1,4}:){0,2}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){2}|(?:(?:[0-9a-f]{1,4}:){0,3}[0-9a-f]{1,4})?::[0-9a-f]{1,4}:|(?:(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4})?::)(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?))|(?:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})?::[0-9a-f]{1,4}|(?:(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})?::)|[Vv][0-9a-f]+\.[a-z0-9\-._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)|(?:[a-z0-9\-._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)(?:\?(?:[a-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[a-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?$",
    re.I,
)
_URL = js_regex(
    r"^(?:https?|ftp):\/\/(?:\S+(?::\S*)?@)?(?:(?!(?:10|127)(?:\.\d{1,3}){3})(?!(?:169\.254|192\.168)(?:\.\d{1,3}){2})(?!172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2})(?:[1-9]\d?|1\d\d|2[01]\d|22[0-3])(?:\.(?:1?\d{1,2}|2[0-4]\d|25[0-5])){2}(?:\.(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-4]))|(?:(?:[a-z0-9\u00a1-\uffff]+-)*[a-z0-9\u00a1-\uffff]+)(?:\.(?:[a-z0-9\u00a1-\uffff]+-)*[a-z0-9\u00a1-\uffff]+)*(?:\.(?:[a-z\u00a1-\uffff]{2,})))(?::\d{2,5})?(?:\/[^\s]*)?$",
    re.I,
)
_EMAIL = js_regex(r"^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$", re.I)
_HOSTNAME = js_regex(r"^(?=.{1,253}\.?$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[-0-9a-z]{0,61}[0-9a-z])?)*\.?$", re.I)
_UUID = js_regex(r"^(?:urn:uuid:)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$", re.I)
# Ajv's BYTE regex has the /m flag: any line may match.
_BYTE = re.compile(r"^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$", re.M)

_STRING_FORMATS = {
    "date": _date,
    "time": lambda s: _time(s, True),
    "date-time": _date_time,
    "uri": lambda s: bool(re.search(r"/|:", s)) and bool(_URI.search(s)),
    "url": lambda s: bool(_URL.search(s)),
    "email": lambda s: bool(_EMAIL.search(s)),
    "hostname": lambda s: bool(_HOSTNAME.search(s)),
    "uuid": lambda s: bool(_UUID.search(s)),
    "byte": lambda s: bool(_BYTE.search(s)),
    "password": lambda s: True,
    "binary": lambda s: True,
}
_NUMBER_FORMATS = {
    "int32": lambda v: float(v).is_integer() and -(2**31) <= v <= 2**31 - 1,
    "int64": lambda v: not math.isinf(v) and float(v).is_integer(),
    "float": lambda v: True,
    "double": lambda v: True,
}

# ---- the validator ----------------------------------------------------------------------------------------------

_COERCIBLE = ("string", "number", "integer", "boolean", "null")


def _type_ok(t: str, v: Any) -> bool:
    jt = _js_type(v)
    if t == "integer":
        return jt == "number" and not math.isinf(v) and float(v).is_integer()
    return jt == t


def _coerce(t: str, v: Any) -> tuple[bool, Any]:
    jt = _js_type(v)
    if t == "string":
        if jt in ("number", "boolean"):
            return True, js_string(v)
        if v is None:
            return True, ""
    elif t in ("number", "integer"):
        if jt == "boolean" or v is None:
            return True, int(bool(v))
        if jt == "string" and v != "":
            n = _to_number(v)
            if n is not None and (t == "number" or (not math.isinf(n) and float(n).is_integer())):
                return True, n
    elif t == "boolean":
        if v == "false" or (jt == "number" and v == 0) or v is None:
            return True, False
        if v == "true" or (jt == "number" and v == 1):
            return True, True
    elif t == "null":
        if v == "" or (jt == "number" and v == 0) or v is False:
            return True, None
    return False, None


def _esc(key: str) -> str:
    return str(key).replace("~", "~0").replace("/", "~1")


class _Validator:
    def __init__(self) -> None:
        self.errors: list[dict] = []

    def err(self, path: str, keyword: str, message: str, **params: Any) -> None:
        self.errors.append({"instancePath": path, "keyword": keyword, "message": message, "params": params})

    def node(self, schema: Any, holder: Any, key: Any, path: str) -> None:
        """Validate holder[key] against schema, converting it in place like Ajv."""
        if schema is True or not isinstance(schema, dict):
            return
        if schema is False:
            self.err(path, "false schema", "boolean schema is false")
            return
        if "type" in schema:
            types = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
            v = holder[key]
            if not any(_type_ok(t, v) for t in types):
                for t in (t for t in types if t in _COERCIBLE):
                    ok, nv = _coerce(t, v)
                    if ok:
                        holder[key] = nv
                        break
                else:
                    self.err(path, "type", f"must be {','.join(types)}", type=",".join(types))
        v = holder[key]
        # untyped keywords
        if "const" in schema and not _js_equal(v, schema["const"]):
            self.err(path, "const", "must be equal to constant")
        if "enum" in schema and not any(_js_equal(v, e) for e in schema["enum"]):
            self.err(path, "enum", "must be equal to one of the allowed values")
        if "not" in schema:
            n = len(self.errors)
            self.node(schema["not"], holder, key, path)
            valid = len(self.errors) == n
            del self.errors[n:]
            if valid:
                self.err(path, "not", "must NOT be valid")
        if "anyOf" in schema:
            n = len(self.errors)
            for sub in schema["anyOf"]:
                m = len(self.errors)
                self.node(sub, holder, key, path)
                if len(self.errors) == m:
                    del self.errors[n:]
                    break
            else:
                self.err(path, "anyOf", "must match a schema in anyOf")
        if "oneOf" in schema:
            n, passing = len(self.errors), 0
            for sub in schema["oneOf"]:
                m = len(self.errors)
                self.node(sub, holder, key, path)
                if len(self.errors) == m:
                    passing += 1
                    if passing == 2:
                        break
            if passing == 1:
                del self.errors[n:]
            else:
                self.err(path, "oneOf", "must match exactly one schema in oneOf")
        for sub in schema.get("allOf", []):
            self.node(sub, holder, key, path)
        v = holder[key]
        jt = _js_type(v)
        if jt == "number":
            self.number(schema, v, path)
        elif jt == "string":
            self.string(schema, v, path)
        elif jt == "array":
            self.array(schema, v, path)
        elif jt == "object":
            self.object(schema, v, path)

    def number(self, s: dict, v: Any, path: str) -> None:
        for kw, op, ok in (("maximum", "<=", lambda a, b: a <= b), ("minimum", ">=", lambda a, b: a >= b),
                           ("exclusiveMaximum", "<", lambda a, b: a < b), ("exclusiveMinimum", ">", lambda a, b: a > b)):
            if _is_num(s.get(kw)) and not ok(v, s[kw]):
                self.err(path, kw, f"must be {op} {js_number(s[kw])}")
        if _is_num(s.get("multipleOf")) and not float(v / s["multipleOf"]).is_integer():
            self.err(path, "multipleOf", f"must be multiple of {js_number(s['multipleOf'])}")
        f = s.get("format")
        if f in _NUMBER_FORMATS and not _NUMBER_FORMATS[f](v):
            self.err(path, "format", f'must match format "{f}"')

    def string(self, s: dict, v: str, path: str) -> None:
        if _is_num(s.get("maxLength")) and len(v) > s["maxLength"]:
            self.err(path, "maxLength", f"must NOT have more than {js_number(s['maxLength'])} characters")
        if _is_num(s.get("minLength")) and len(v) < s["minLength"]:
            self.err(path, "minLength", f"must NOT have fewer than {js_number(s['minLength'])} characters")
        if isinstance(s.get("pattern"), str) and not js_regex(s["pattern"]).search(v):
            self.err(path, "pattern", f'must match pattern "{s["pattern"]}"')
        f = s.get("format")
        if f in _STRING_FORMATS and not _STRING_FORMATS[f](v):
            self.err(path, "format", f'must match format "{f}"')

    def array(self, s: dict, v: list, path: str) -> None:
        if _is_num(s.get("maxItems")) and len(v) > s["maxItems"]:
            self.err(path, "maxItems", f"must NOT have more than {js_number(s['maxItems'])} items")
        if _is_num(s.get("minItems")) and len(v) < s["minItems"]:
            self.err(path, "minItems", f"must NOT have fewer than {js_number(s['minItems'])} items")
        items = s.get("items")
        if isinstance(items, list):
            for i, sub in enumerate(items[: len(v)]):
                self.node(sub, v, i, f"{path}/{i}")
            extra = s.get("additionalItems")
            for i in range(len(items), len(v)):
                if extra is False:
                    self.err(path, "additionalItems", f"must NOT have more than {len(items)} items")
                    break
                self.node(extra, v, i, f"{path}/{i}")
        elif items is not None:
            for i in range(len(v)):
                self.node(items, v, i, f"{path}/{i}")

    def object(self, s: dict, v: dict, path: str) -> None:
        if _is_num(s.get("maxProperties")) and len(v) > s["maxProperties"]:
            self.err(path, "maxProperties", f"must NOT have more than {js_number(s['maxProperties'])} properties")
        if _is_num(s.get("minProperties")) and len(v) < s["minProperties"]:
            self.err(path, "minProperties", f"must NOT have fewer than {js_number(s['minProperties'])} properties")
        for r in s.get("required", []):
            if r not in v:
                self.err(path, "required", f"must have required property '{r}'", missingProperty=r)
        props = s.get("properties") or {}
        pattern_props = s.get("patternProperties") or {}
        if "additionalProperties" in s:
            ap = s["additionalProperties"]
            for k in list(v.keys()):
                if k in props or any(js_regex(p).search(k) for p in pattern_props):
                    continue
                if ap is False:
                    self.err(path, "additionalProperties", "must NOT have additional properties", additionalProperty=k)
                else:
                    self.node(ap, v, k, f"{path}/{_esc(k)}")
        for k, sub in props.items():
            if k in v:
                self.node(sub, v, k, f"{path}/{_esc(k)}")
        for p, sub in pattern_props.items():
            for k in list(v.keys()):
                if js_regex(p).search(k):
                    self.node(sub, v, k, f"{path}/{_esc(k)}")


def _message(e: dict) -> str:
    """The TS executor's wording (server/exec/executor.ts validate)."""
    if e["keyword"] == "required":
        return f'missing required param "{e["params"]["missingProperty"]}"'
    if e["keyword"] == "additionalProperties":
        return f'unknown param "{e["params"]["additionalProperty"]}"'
    where = e["instancePath"][1:].replace("/", ".") if e["instancePath"] else ""
    return f'"{where or "params"}" {e["message"]}'


def validate_params(schema: dict, params: dict) -> tuple[dict, str | None]:
    """(converted copy, None) when valid, else (unchanged copy, message)."""
    holder = {"": copy.deepcopy(params)}
    v = _Validator()
    v.node(schema, holder, "", "")
    if v.errors:
        return copy.deepcopy(params), "; ".join(_message(e) for e in v.errors)
    return holder[""], None
