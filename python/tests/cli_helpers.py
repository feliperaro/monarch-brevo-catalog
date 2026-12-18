"""A throwaway repo root (package.json + catalog/brevo/catalog.json) and CliDeps wired to fakes."""
import json

import httpx
from actions import ALL, VAULT

from brevo_catalog.cli import CliDeps
from brevo_catalog.vault import Vault


def make_root(tmp_path, actions=ALL):
    (tmp_path / "package.json").write_text("{}", encoding="utf-8")
    d = tmp_path / "catalog" / "brevo"
    d.mkdir(parents=True)
    (d / "catalog.json").write_text(json.dumps({"product": "brevo", "generatedAt": "now", "actions": actions}), encoding="utf-8")
    return tmp_path


def deps(root, handler, seen=None, vault=VAULT, **kw):
    def h(req):
        if seen is not None:
            seen.append(req)
        return handler(req)
    return CliDeps(root=lambda: root, vault=lambda r: Vault(vault), http=lambda: httpx.Client(transport=httpx.MockTransport(h)), **kw)


def evidence(root):
    d = root / "catalog" / "brevo" / "replays-python"
    return [json.loads(f.read_text(encoding="utf-8")) for f in d.glob("*.json")] if d.is_dir() else []
