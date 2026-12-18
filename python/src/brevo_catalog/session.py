"""Values from the signed-in browser session (Playwright storage state), with the same rules as the TS app."""
from __future__ import annotations

import time
from urllib.parse import urlsplit


def _now(now: float | None) -> float:
    return time.time() if now is None else now


def _expired(c: dict, now: float) -> bool:
    exp = c.get("expires", -1) or 0
    return exp > 0 and exp < now


def cookie_header_for(ss: dict, url: str, now: float | None = None) -> str:
    """The Cookie header a browser would send for this URL (server/connect/session.ts cookieHeaderFor)."""
    u = urlsplit(url)
    host = (u.hostname or "").lower()
    path = u.path or "/"
    t = _now(now)
    out = []
    for c in ss.get("cookies", []):
        d = str(c.get("domain", "")).lower()
        domain_ok = (host == d[1:] or host.endswith(d)) if d.startswith(".") else host == d
        p = c.get("path") or "/"
        path_ok = path == p or path.startswith(p if p.endswith("/") else p + "/") or p == "/"
        secure_ok = not c.get("secure") or u.scheme == "https"
        if domain_ok and path_ok and not _expired(c, t) and secure_ok:
            out.append(f"{c['name']}={c['value']}")
    return "; ".join(out)


def cookie_value(ss: dict | None, name: str, url: str, now: float | None = None) -> str | None:
    header = cookie_header_for(ss, url, now) if ss else ""
    for pair in header.split("; "):
        if pair.startswith(f"{name}="):
            return pair[len(name) + 1:]
    # The app's own script can read a cookie of its host and send it as a header to another host (app.x.com -> api.x.com).
    t = _now(now)
    for c in (ss or {}).get("cookies", []):
        if c.get("name") == name and not _expired(c, t):
            return c.get("value")
    return None


def local_storage_value(ss: dict | None, origin: str, key: str, prefix: str | None = None) -> str | None:
    origins = (ss or {}).get("origins") or []

    def item(o: dict | None):
        if not o:
            return None
        return next((x for x in o.get("localStorage") or [] if x.get("name") == key), None)

    it = item(next((o for o in origins if o.get("origin") == origin), None))
    if it is None:
        it = next((i for i in (item(o) for o in origins) if i), None)
    return (prefix or "") + it["value"] if it else None
