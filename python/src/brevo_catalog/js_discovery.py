"""Finds a web app's internal API hosts by reading its public JavaScript: no login, no browser.

Starts from the app shell's HTML, follows every script it loads and the webpack chunk maps inside them, and counts
the product-domain API hosts the code mentions. A cross-check then says, for each private action in the catalog,
whether the host it calls appears in that public code. Only public files are read; nothing about any account is.
"""
from __future__ import annotations

import re
from collections import Counter
from typing import Callable
from urllib.parse import urljoin, urlparse

_SCRIPT = re.compile(r'(?:src|href)="([^"]+\.js(?:\?[^"]*)?)"')
# webpack: "prefix"+(id or expr)+"."+{id:"hash",...}[e]+".js"
_CHUNKMAP = re.compile(
    r'"([A-Za-z0-9_./-]*)"\s*\+\s*(?:\([^)]{0,80}\)|\w+)\s*\+\s*"([.-])"\s*\+\s*'
    r'\{((?:[\w"]+:"[0-9a-f]{4,32}",?)+)\}\[\w+\]\s*\+\s*"(\.js)"'
)
_PAIR = re.compile(r'"?(\w+)"?:"([0-9a-f]+)"')
_API_WORDS = re.compile(r"api|backend|service|engine|http|functions")
_REMOTE = re.compile(r'https://[a-z0-9.-]+/[A-Za-z0-9_./-]*(?:remoteEntry|Container)[A-Za-z0-9_.-]*\.js')


def script_urls(html: str, page_url: str) -> list[str]:
    """Every .js the page loads, absolute, in page order."""
    out: list[str] = []
    for u in _SCRIPT.findall(html):
        full = urljoin(page_url, u)
        if full not in out:
            out.append(full)
    return out


def chunk_urls(js: str, js_url: str) -> list[str]:
    """The lazy chunks a webpack runtime can load, resolved next to the file that declares them."""
    base = js_url.rsplit("/", 1)[0] + "/"
    out: list[str] = []
    for prefix, sep, body, ext in _CHUNKMAP.findall(js):
        for cid, h in _PAIR.findall(body):
            u = base + prefix + cid + sep + h + ext
            if u not in out:
                out.append(u)
    return out


def internal_hosts(text: str, domain: str) -> dict[str, int]:
    """API-looking hosts on the product's domain that this text mentions (1 each: counts add up per file)."""
    pat = re.compile(r"(?:https?:)?//([a-z0-9-]+(?:\.[a-z0-9-]+)*\." + re.escape(domain) + r")\b")
    return {h: 1 for h in sorted(set(pat.findall(text))) if _API_WORDS.search(h.split(".")[0])}


def discover(start_url: str, fetch: Callable[[str], str], max_files: int = 300) -> dict:
    """Breadth-first over the shell's scripts and their chunks. hosts = how many files mention each API host."""
    domain = ".".join(urlparse(start_url).hostname.split(".")[-2:])
    queue, seen = [start_url], {start_url}
    hosts: Counter[str] = Counter()
    files = 0
    while queue and files < max_files:
        url = queue.pop(0)
        text = fetch(url)
        files += 1
        hosts.update(internal_hosts(text, domain))
        found = script_urls(text, url) if url == start_url else chunk_urls(text, url) + _REMOTE.findall(text)
        for u in found:
            if u not in seen:
                seen.add(u)
                queue.append(u)
    return {"start": start_url, "files": files, "hosts": dict(sorted(hosts.items(), key=lambda kv: (-kv[1], kv[0])))}


def crosscheck(catalog: dict, hosts: dict[str, int]) -> list[dict]:
    """For each private action: the call it makes, and whether its host is named in the public JS."""
    rows = []
    for a in catalog["actions"]:
        b = next((b for b in a["bindings"] if b["kind"] == "private"), None)
        if not b:
            continue
        rows.append({
            "id": a["id"],
            "call": f'{b["method"]} {b["baseUrl"]}{b["pathTemplate"]}',
            "hostInPublicJs": urlparse(b["baseUrl"]).hostname in hosts,
        })
    return rows
