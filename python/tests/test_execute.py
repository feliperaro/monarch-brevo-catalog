import json

import httpx
import pytest
from actions import CREATE_CONTACT, GET_CONTACT, PRIVATE_LISTS, SEARCH_POST, VAULT

from brevo_catalog.execute import MAX_RESULT_CHARS, execute_action, reads_only, truncate
from brevo_catalog.redact import REDACTED
from brevo_catalog.vault import Vault


def client(handler, seen=None):
    def h(req):
        if seen is not None:
            seen.append(req)
        return handler(req)
    return httpx.Client(transport=httpx.MockTransport(h))


def run(action, params, handler, vault=VAULT, seen=None, **kw):
    return execute_action(action, params, vault=Vault(vault), http=client(handler, seen), **kw)


def test_validation_error_sends_nothing():
    seen = []
    r = run(CREATE_CONTACT, {}, lambda q: httpx.Response(201), seen=seen)
    assert not r.ok and r.error["code"] == "VALIDATION" and 'missing required param "email"' in r.error["message"]
    assert seen == []


def test_not_connected():
    r = run(CREATE_CONTACT, {"email": "a@example.com"}, lambda q: httpx.Response(201), vault={})
    assert r.error["code"] == "NOT_CONNECTED" and "API key" in r.error["message"]
    r = run(PRIVATE_LISTS, {}, lambda q: httpx.Response(200), vault={"brevo:apiKey": "k"})
    assert r.error["code"] == "NOT_CONNECTED" and "session" in r.error["message"]


def test_ok_json_with_key_on_wire_but_redacted_in_record():
    seen = []
    r = run(CREATE_CONTACT, {"email": "mc-test-1@example.com", "listIds": ["2"]}, lambda q: httpx.Response(201, json={"id": 42}), seen=seen)
    assert r.ok and r.status == 201 and r.body == {"id": 42} and r.binding == "public"
    sent = seen[0]
    assert sent.headers["api-key"] == VAULT["brevo:apiKey"] and sent.headers["content-type"] == "application/json"
    assert json.loads(sent.content) == {"email": "mc-test-1@example.com", "listIds": [2]}  # coerced before sending
    assert r.request["headers"]["api-key"] == REDACTED and r.request["body"] == {"email": "mc-test-1@example.com", "listIds": [2]}


def test_empty_201_is_ok_with_no_body():
    r = run(CREATE_CONTACT, {"email": "mc-test-1@example.com"}, lambda q: httpx.Response(204))
    assert r.ok and r.body is None and r.raw_body is None


def test_public_401_is_auth():
    r = run(GET_CONTACT, {"identifier": "x"}, lambda q: httpx.Response(401, json={"message": "Key not found"}))
    assert r.error["code"] == "AUTH" and "Key not found" in r.error["message"]


def test_private_html_is_session_expired():
    seen = []
    r = run(PRIVATE_LISTS, {}, lambda q: httpx.Response(200, html="<html>login</html>"), seen=seen)
    assert r.error["code"] == "SESSION_EXPIRED" and r.body is None
    assert seen[0].headers["x-csrf-token"] == "csrf-fake-111" and "XSRF-TOKEN=csrf-fake-111" in seen[0].headers["cookie"]
    assert r.request["headers"]["cookie"] == REDACTED


def test_private_redirect_to_login_is_session_expired():
    r = run(PRIVATE_LISTS, {}, lambda q: httpx.Response(302, headers={"location": "/account/login"}))
    assert r.error["code"] == "SESSION_EXPIRED"
    r = run(PRIVATE_LISTS, {}, lambda q: httpx.Response(302, headers={"location": "https://id.example.com/x"}), login_hosts=["id.example.com"])
    assert r.error["code"] == "SESSION_EXPIRED"


def test_private_ok_json():
    r = run(PRIVATE_LISTS, {}, lambda q: httpx.Response(200, json={"lists": [{"id": 1, "name": "Newsletter"}]}))
    assert r.ok and r.binding == "private"


def test_http_error_keeps_details():
    r = run(GET_CONTACT, {"identifier": "x"}, lambda q: httpx.Response(500, json={"code": "boom"}))
    assert r.error == {"code": "HTTP", "message": "HTTP 500", "details": {"code": "boom"}}


def test_network_error():
    def boom(q):
        raise httpx.ConnectError("no route")
    r = run(GET_CONTACT, {"identifier": "x"}, boom)
    assert r.error["code"] == "NETWORK" and "no route" in r.error["message"]


def test_long_body_is_cut_but_raw_kept():
    r = run(GET_CONTACT, {"identifier": "x"}, lambda q: httpx.Response(200, json={"s": "x" * 25_000}))
    assert r.truncated and r.body.endswith("…[truncated]") and len(r.body) == MAX_RESULT_CHARS + len("…[truncated]")
    assert r.raw_body == {"s": "x" * 25_000}


def test_text_body_that_looks_like_json_is_parsed():
    r = run(GET_CONTACT, {"identifier": "x"}, lambda q: httpx.Response(200, text=' {"a": 1}', headers={"content-type": "text/plain"}))
    assert r.body == {"a": 1}


def test_truncate():
    assert truncate({"a": 1}) == ({"a": 1}, False)
    assert truncate(None) == (None, False)


def test_reads_only():
    calls = []

    def ex(a, p, prefer=None):
        calls.append(a["id"])
        return run(a, p, lambda q: httpx.Response(200, json={}))

    guarded = reads_only(ex)
    r = guarded(CREATE_CONTACT, {"email": "a@example.com"}, None)
    assert r.error["code"] == "BLOCKED" and "create, POST" in r.error["message"]
    assert guarded(SEARCH_POST, {}, None).error["code"] == "BLOCKED"
    assert guarded(GET_CONTACT, {"identifier": "x"}, None).ok
    assert calls == ["contacts.getContactInfo"]


def test_auth_message_falls_back_to_whole_body():
    r = run(GET_CONTACT, {"identifier": "x"}, lambda q: httpx.Response(403, json={"message": None, "code": "unauthorized"}))
    assert '{"message":null,"code":"unauthorized"}' in r.error["message"]
    r = run(GET_CONTACT, {"identifier": "x"}, lambda q: httpx.Response(401, text="nope"))
    assert "(401): nope." in r.error["message"]


def test_auth_message_unrecognised_ip_is_one_plain_instruction():
    from brevo_catalog.execute import auth_message
    m = auth_message(401, "We have detected you are using an unrecognised IP address 203.0.113.7. If you performed this action make sure to add the new IP address in this link: https://app.brevo.com/security/authorised_ips")
    assert m == ("Blocked: unrecognised IP address. This machine's IP isn't on the account's authorised list yet. "
                 "Approve it at https://app.brevo.com/security/authorised_ips (or turn IP blocking off there), then try again.")
    assert auth_message(401, "Key not found") == "The API key was rejected (401): Key not found. Paste a new key on the Connect page."


def test_expired_session_message_names_steps_the_ui_has():
    """Final review M3: the agent repeats this text to the user."""
    from brevo_catalog import execute
    import inspect
    src = inspect.getsource(execute)
    assert "On the Connect page, click Forget, then Sign in again, then retry." in src
    assert "web session" not in src and "Catalog page" not in src


def test_auth_message_unrecognised_ip_without_an_address_is_still_the_plain_instruction():
    from brevo_catalog.execute import auth_message
    assert auth_message(401, "Access refused: unrecognised IP.").startswith("Blocked: unrecognised IP address.")
