import pytest
from conftest import cases

from brevo_catalog.redact import REDACTED, expand_secrets, redact_headers, redact_url, redact_value, scan_for_secrets

FNS = {"value": redact_value, "headers": redact_headers, "url": redact_url, "scan": scan_for_secrets}


@pytest.mark.parametrize("case", cases("redact"))
def test_redaction_matches_ts(case):
    i = case["input"]
    got = expand_secrets(i["input"]) if i["fn"] == "expand" else FNS[i["fn"]](i["input"], i["known"])
    assert got == case["expected"]


def test_redacted_marker():
    assert REDACTED == "[REDACTED]"


def test_url_with_malformed_percent_falls_back_to_string_scrub():
    assert redact_url("https://a.example.com/x%zz/secretvalue123", ["secretvalue123"]) == "https://a.example.com/x%zz/[REDACTED]"


def test_url_normalisation_like_whatwg():
    assert redact_url("HTTPS://API.Brevo.com:443/v3/a?b=1#frag", []) == "https://api.brevo.com/v3/a?b=1#frag"
    assert redact_url("https://api.brevo.com", []) == "https://api.brevo.com/"
    assert redact_url("https://api.brevo.com/a/./b/../c", []) == "https://api.brevo.com/a/c"


def test_emails_share_pseudonyms_within_one_call_only():
    assert redact_value(["a@corp.io", "b@corp.io", "A@corp.io"], []) == ["user-1@example.com", "user-2@example.com", "user-1@example.com"]
    assert redact_value("b@corp.io", []) == "user-1@example.com"
