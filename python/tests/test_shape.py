"""Committed evidence keeps the structure of an answer, not the user's data: the Python twin of server/catalog/shape.ts
, with the same cases as tests/catalog/shape.test.ts and golden parity (npm run export:golden)."""
import pytest
from conftest import cases

from brevo_catalog.shape import shape_of


def test_shape_of_keeps_keys_and_types_only():
    assert shape_of({"id": 7, "name": "Felipe Co", "tags": ["vip", "x"], "ok": True, "n": None, "price": 1.5}) == {
        "id": "<integer>", "name": "<string>", "tags": ["<string>"], "ok": "<boolean>", "n": None, "price": "<number>"}
    assert shape_of([]) == []
    assert shape_of("plain") == "<string>"
    assert shape_of(2.0) == "<integer>"  # JSON 2.0 is an integer in JS


def test_keys_that_hold_user_data_are_shaped_too():
    assert shape_of({"maria.silva@gmail.com": {"a": 1}, "ok": 2}) == {"<key>": {"a": "<integer>"}, "ok": "<integer>"}
    assert shape_of({"mc-test-a@example.com": 1, "Maria Silva": 1}) == {"mc-test-a@example.com": "<integer>", "<key>": "<integer>"}


def test_deep_values_stop_at_depth_8():
    v: object = 1
    for _ in range(10):
        v = {"a": v}
    s = shape_of(v)
    for _ in range(8):
        s = s["a"]
    assert s == "<object>"


@pytest.mark.parametrize("c", cases("shape"))
def test_shape_of_matches_typescript(c):
    """Golden parity with shapeOf in server/catalog/shape.ts (npm run export:golden)."""
    assert shape_of(c["input"]["value"]) == c["expected"]
