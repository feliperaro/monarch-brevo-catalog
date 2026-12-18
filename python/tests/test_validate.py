import copy

import pytest
from conftest import cases

from brevo_catalog.validate import js_regex, validate_params


@pytest.mark.parametrize("case", cases("validation"))
def test_validation_matches_ts(case):
    i, exp = case["input"], case["expected"]
    params, error = validate_params(i["schema"], copy.deepcopy(i["params"]))
    if exp["ok"]:
        assert error is None
        assert _same(params, exp["params"])
    else:
        assert error == exp["message"]


def _same(a, b):
    """Deep equality where true/false never equal 1/0 (Python's == says they do; JSON does not)."""
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is type(b) and a == b
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_same(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b))
    return a == b and (type(a) is type(b) or all(isinstance(x, (int, float)) for x in (a, b)))


def test_does_not_mutate_input():
    p = {"v": "3"}
    out, err = validate_params({"type": "object", "properties": {"v": {"type": "integer"}}}, p)
    assert err is None and out == {"v": 3} and p == {"v": "3"}


def test_bool_is_not_a_number_for_enum():
    _, err = validate_params({"type": "object", "properties": {"v": {"enum": [1, 2]}}}, {"v": True})
    assert err == '"v" must be equal to one of the allowed values'


def test_coerced_values_keep_json_types():
    out, _ = validate_params({"type": "object", "properties": {"a": {"type": "integer"}, "b": {"type": "number"}, "c": {"type": "string"}}}, {"a": "1e3", "b": " 2.5 ", "c": 2.0})
    assert out == {"a": 1000, "b": 2.5, "c": "2"} and type(out["a"]) is int


def test_js_regex_dollar_is_end_of_input():
    assert js_regex("^[a-z]+$").search("abc") and not js_regex("^[a-z]+$").search("abc\n")
    assert js_regex(r"^a\$$").search("a$") and js_regex("^[$]+$").search("$$")
