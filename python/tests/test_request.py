import pytest
from conftest import cases

from brevo_catalog import jsfmt
from brevo_catalog.request import build_request, pick_binding
from brevo_catalog.session import cookie_header_for
from brevo_catalog.vault import Vault


@pytest.mark.parametrize("case", cases("requests"))
def test_build_request_matches_ts(case):
    i, exp = case["input"], case["expected"]
    got = build_request(i["binding"], i["params"], api_key=i.get("apiKey"), storage_state=i.get("storageState"), vault=Vault(i["vault"]))
    assert got.method == exp["method"]
    assert got.url == exp["url"]
    assert got.headers == exp["headers"]
    assert got.body == exp["body"]
    assert got.payload.kind == exp["payload"]["kind"]
    assert got.payload.text == exp["payload"].get("text")
    assert got.payload.entries == ([tuple(e) for e in exp["payload"]["entries"]] if "entries" in exp["payload"] else None)


@pytest.mark.parametrize("case", cases("cookies"))
def test_cookie_header_matches_ts(case):
    assert cookie_header_for(case["input"]["storageState"], case["input"]["url"]) == case["expected"]


def test_build_request_does_not_mutate_inputs(golden):
    c = next(x for x in golden["requests"] if x["name"].startswith("body template"))["input"]
    import copy
    b, p = copy.deepcopy(c["binding"]), copy.deepcopy(c["params"])
    build_request(b, p, api_key="k", storage_state=None, vault=Vault({}))
    assert b == c["binding"] and p == c["params"]


def test_pick_binding():
    pub, priv = {"kind": "public"}, {"kind": "private"}
    assert pick_binding({"bindings": [priv, pub]}) is pub
    assert pick_binding({"bindings": [priv, pub]}, "private") is priv
    assert pick_binding({"bindings": [priv]}, "public") is priv
    assert pick_binding({"bindings": [pub]}, "private") is pub


def test_jsfmt():
    assert jsfmt.js_json({"a": 1.0, "b": [True, None], "c": "Peña\n"}) == '{"a":1,"b":[true,null],"c":"Peña\\n"}'
    assert jsfmt.js_string(True) == "true" and jsfmt.js_string(None) == "null" and jsfmt.js_string(2.0) == "2"
    assert jsfmt.js_string(1.5) == "1.5" and jsfmt.js_string(0.00001) == "0.00001" and jsfmt.js_string(1e-7) == "1e-7"
    assert jsfmt.js_string(1e21) == "1e+21" and jsfmt.js_string(1e20) == "100000000000000000000"
    assert jsfmt.encode_uri_component("Peña/1 ~*'()!") == "Pe%C3%B1a%2F1%20~*'()!"
    assert jsfmt.url_search_params([("q", "a b~*'"), ("é", "1")]) == "q=a+b%7E*%27&%C3%A9=1"


def test_search_params_set():
    from brevo_catalog.request import _search_params_set
    assert _search_params_set([("a", "1"), ("s", "x"), ("b", "2"), ("s", "y")], "s", "new") == [("a", "1"), ("s", "new"), ("b", "2")]
    assert _search_params_set([("a", "1")], "s", "v") == [("a", "1"), ("s", "v")]


def test_private_call_sends_saved_browser_identity():
    b = {"kind": "private", "method": "GET", "baseUrl": "https://contacts-api-v2.brevo.com", "pathTemplate": "/lists/get-lists",
         "params": [], "inputSchema": {"type": "object"},
         "auth": {"type": "session", "ref": "brevo:storageState", "headers": [{"name": "origin", "source": {"kind": "static", "value": "https://app.brevo.com"}}]}}
    ss = {"cookies": [], "origins": [], "identity": {"userAgent": "Mozilla/5.0 test", "platform": "Linux"}}
    h = build_request(b, {}, api_key=None, storage_state=ss, vault=Vault({})).headers
    assert h["user-agent"] == "Mozilla/5.0 test"
    assert h["sec-ch-ua-platform"] == '"Linux"'
    assert (h["sec-fetch-site"], h["sec-fetch-mode"], h["sec-fetch-dest"]) == ("same-site", "cors", "empty")
    assert "user-agent" not in build_request(b, {}, api_key=None, storage_state={"cookies": [], "origins": []}, vault=Vault({})).headers
