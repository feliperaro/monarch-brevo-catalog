import pytest
from conftest import cases

from brevo_catalog.verify import is_verified_by


@pytest.mark.parametrize("case", cases("verify"))
def test_verification_matches_ts(case):
    assert is_verified_by(case["input"]["write"], case["input"]["read"]) is case["expected"]


def test_float_id_matches_integer_id():
    assert is_verified_by({"params": {}, "resource": "lists", "responseBody": {"id": 9.0}}, {"body": [{"id": 9}], "resource": "lists"})


def test_delete_lookup_with_empty_text_body_cannot_tell():
    # TS: typeof r.body === "string" -> false, checked before the "empty answer" rule
    assert not is_verified_by({"params": {"id": 77}, "resource": "contacts", "verb": "delete"}, {"body": "", "params": {"id": 77}, "resource": "contacts"})


def test_null_status_is_not_ok():
    # TS: r.status !== undefined && (r.status < 200 ...): null < 200 is true in JS
    assert not is_verified_by({"params": {"email": "mc-test-1@example.com"}, "resource": "contacts"}, {"body": {"email": "mc-test-1@example.com"}, "resource": "contacts", "status": None})
