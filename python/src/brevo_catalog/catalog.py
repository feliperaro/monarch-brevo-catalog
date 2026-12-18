"""Load the action catalog the TypeScript app writes (catalog/<product>/catalog.json). Read-only."""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path


def find_root(start: Path | None = None) -> Path:
    """The repo root: the nearest folder (from `start` or the cwd, upwards) holding both catalog/ and package.json."""
    here = (start or Path.cwd()).resolve()
    for d in (here, *here.parents):
        if (d / "catalog").is_dir() and (d / "package.json").is_file():
            return d
    raise FileNotFoundError("run inside the monarch-brevo-catalog repo")


def catalog_dir(root: Path, product: str = "brevo") -> Path:
    return root / "catalog" / product


@dataclass
class Catalog:
    product: str
    generated_at: str
    actions: list[dict]

    def __post_init__(self) -> None:
        self._by_id = {a["id"]: a for a in self.actions}

    def get(self, action_id: str) -> dict | None:
        return self._by_id.get(action_id)

    def counts(self) -> dict[str, int]:
        out = {"public": 0, "private": 0, "both": 0}
        for a in self.actions:
            out[a["visibility"]] += 1
        return out


def load_catalog(root: Path, product: str = "brevo") -> Catalog:
    raw = json.loads((catalog_dir(root, product) / "catalog.json").read_text(encoding="utf-8"))
    for a in raw["actions"]:
        if not a.get("bindings"):
            raise ValueError(f"catalog action {a.get('id')} has no bindings")
    return Catalog(product=raw["product"], generated_at=raw["generatedAt"], actions=raw["actions"])
