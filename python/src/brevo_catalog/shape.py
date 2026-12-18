"""Committed evidence keeps structure, not the user's data: the Python twin of shapeOf in server/catalog/shape.ts.
The full answer stays in memory (the agent reads it, verification uses it); only what is written to catalog/ is shaped."""
from __future__ import annotations

import re
from typing import Any

from .redact import _js_len

_TEST_EMAIL_DOMAIN = re.compile(r"@example\.(com|org|net)$", re.I)


def _is_test_string(s: str) -> bool:
    return s.startswith("mc-test-") or bool(_TEST_EMAIL_DOMAIN.search(s.strip()))


def _safe_key(k: str) -> str:
    """Object keys can be data too ({"maria@gmail.com": …}): keys with an @, a space or over 40 characters become "<key>"."""
    return k if _is_test_string(k) or not ("@" in k or re.search(r"\s", k) or _js_len(k) > 40) else "<key>"


def shape_of(v: Any, depth: int = 0) -> Any:
    """Keys kept, values replaced by their JSON type; arrays shaped by their first item."""
    if v is None:
        return None
    if isinstance(v, str):
        return "<string>"
    if isinstance(v, bool):
        return "<boolean>"
    if isinstance(v, int):
        return "<integer>"
    if isinstance(v, float):
        return "<integer>" if v.is_integer() else "<number>"
    if depth >= 8:
        return "<object>"
    if isinstance(v, list):
        return [shape_of(v[0], depth + 1)] if v else []
    if isinstance(v, dict):
        return {_safe_key(k): shape_of(x, depth + 1) for k, x in v.items()}
    return f"<{type(v).__name__}>"
