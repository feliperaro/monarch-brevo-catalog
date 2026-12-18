import json
from pathlib import Path

import pytest

FIXTURES = Path(__file__).resolve().parent / "fixtures"
GOLDEN = json.loads((FIXTURES / "golden.json").read_text(encoding="utf-8"))


@pytest.fixture
def golden():
    return GOLDEN


def cases(section: str):
    """pytest.param per golden case, id = case name."""
    return [pytest.param(c, id=c["name"]) for c in GOLDEN[section]]
