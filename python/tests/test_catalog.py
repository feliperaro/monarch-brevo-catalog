import json
from pathlib import Path

import pytest

from brevo_catalog.catalog import find_root, load_catalog
from brevo_catalog.cli import main

PY_DIR = Path(__file__).resolve().parents[1]
REPO = PY_DIR.parent


def test_find_root_from_python_dir():
    assert (find_root(PY_DIR) / "package.json").exists()


def test_find_root_from_repo_root():
    assert find_root(REPO) == REPO


def test_find_root_outside_repo(tmp_path):
    with pytest.raises(FileNotFoundError):
        find_root(tmp_path)


def test_load_real_catalog():
    c = load_catalog(REPO)
    assert c.product == "brevo"
    total = len(json.loads((REPO / "catalog" / "brevo" / "catalog.json").read_text(encoding="utf-8"))["actions"])
    assert total > 300 and len(c.actions) == total  # every catalogued action loads (371 after the live run)
    assert c.get("contacts.createContact")["verb"] == "create"
    assert c.get("nope") is None
    assert sum(c.counts().values()) == total


def test_list_command(capsys):
    assert main(["list", "--visibility", "public"]) == 0
    assert "contacts.createContact" in capsys.readouterr().out
