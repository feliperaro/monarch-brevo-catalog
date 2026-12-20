"""Evidence for the reviewers: one redacted JSON file per Python run (ReplayRun shape + runtime/mode) and a Markdown report.
Lives under catalog/<product>/replays-python/, separate from the TS app's replays/, so the two writers never collide."""
from __future__ import annotations

import json
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from .catalog import Catalog, catalog_dir
from .execute import ExecResult, truncate
from .redact import redact_value
from .shape import shape_of

Mode = Literal["scripted", "agent", "suite", "cleanup"]


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def evidence_dir(root: Path, product: str = "brevo") -> Path:
    return catalog_dir(root, product) / "replays-python"


def report_path(root: Path, product: str = "brevo") -> Path:
    return catalog_dir(root, product) / "PYTHON_REPLAY.md"


def new_run(action: dict, params: dict, r: ExecResult, *, chat_id: str, mode: Mode, known: list[str]) -> dict:
    # Committed evidence is the shape of the answer, never the user's data (as the TS app stores it). Redact first, so a
    # secret can never become a key; cut last, for very wide shapes.
    stored, _ = truncate(shape_of(redact_value(r.raw_body if r.raw_body is not None else r.body, known)))
    return {
        "runId": str(uuid.uuid4()), "chatId": chat_id, "at": now_iso(), "actionId": action["id"], "binding": r.binding,
        "freshAgent": mode != "scripted", "params": redact_value(params, known), "request": r.request,
        "response": {"status": r.status, "body": stored}, "ok": r.ok, "runtime": "python", "mode": mode,
    }


def _write_lf(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex[:8]}.tmp")
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
    os.replace(tmp, path)


class EvidenceStore:
    def __init__(self, dir: Path):
        self.dir = dir

    def save(self, run: dict) -> None:
        _write_lf(self.dir / f"{run['runId']}.json", json.dumps(run, indent=2, ensure_ascii=False) + "\n")

    def list(self) -> list[dict]:
        if not self.dir.is_dir():
            return []
        runs = [json.loads(f.read_text(encoding="utf-8")) for f in self.dir.glob("*.json")]
        return sorted(runs, key=lambda r: (r["at"], r["runId"]))


def _cell(s: str) -> str:
    return s.replace("|", "\\|").replace("\n", " ")[:140]


def write_report(store: EvidenceStore, catalog: Catalog, path: Path) -> None:
    runs = store.list()
    rows = []
    for r in runs:
        a = catalog.get(r["actionId"]) or {"name": r["actionId"], "visibility": "?", "verb": "?"}
        result = f"ok ({r['response']['status']})" if r["ok"] else f"failed ({r['response']['status']})"
        verified = f"`{r['verifiedBy']['actionId']}`" if r.get("verifiedBy") else "(read)" if r["ok"] and a["verb"] == "read" else "-"
        rows.append(f"| {_cell(a['name'])} (`{r['actionId']}`) | {a['visibility']} | {a['verb']} | {r['binding']} | {r['mode']} | {result} | {verified} | "
                    f"[{r['runId'][:8]}](replays-python/{r['runId']}.json) | {_cell(r.get('agentLastLine', '')) or '-'} |")
    lines = [
        f"# Python client replay report: {catalog.product}",
        "",
        f"Generated {now_iso()} by the Python client (`python/`), which shares no code with the TS app: it reads only "
        "`catalog.json` and the encrypted vault. Modes: `scripted` (named action, no model), `agent` / `suite` / `cleanup` "
        "(a fresh agent conversation with the model that sees only the catalog tools).",
        "",
        f"Runs: {len(runs)} · actions run: {len({r['actionId'] for r in runs})} · ok: {sum(1 for r in runs if r['ok'])} · "
        f"verified writes: {sum(1 for r in runs if r.get('verifiedBy'))} · private-binding runs: {sum(1 for r in runs if r['binding'] == 'private')}",
        "",
        "| Action | Visibility | Verb | Binding | Mode | Result | Verified by | Run | Agent's last line |",
        "|---|---|---|---|---|---|---|---|---|",
        *rows,
    ]
    _write_lf(path, "\n".join(lines) + "\n")
