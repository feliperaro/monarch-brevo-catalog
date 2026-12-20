from brevo_catalog.js_discovery import chunk_urls, crosscheck, discover, internal_hosts, script_urls

SHELL = '''<html><head><link href="https://product-homepage.brevo.com/remoteEntryContainer.js">
<script src="https://mfe.brevo.com/spa-mfe.app.5d16.js"></script><script src="/static/main.js"></script></head></html>'''

LOADER = 'g.u=e=>"spa-mfe."+(550===e?"CommonBanner":e)+"."+{99:"0e25",422:"f565"}[e]+".js",g.p="x"'

BUNDLE = '''const A="https://contacts-api-v2.brevo.com",B="//crm-backend-api.brevo.com/crm/backend";
const C="https://designsystem.brevo.com/icons.svg";fetch(A+"/lists/get-lists");'''


def test_script_urls_reads_absolute_and_relative_js_from_the_app_shell():
    assert script_urls(SHELL, "https://app.brevo.com/") == [
        "https://product-homepage.brevo.com/remoteEntryContainer.js",
        "https://mfe.brevo.com/spa-mfe.app.5d16.js",
        "https://app.brevo.com/static/main.js",
    ]


def test_chunk_urls_expands_a_webpack_chunk_map_next_to_the_loader():
    assert chunk_urls(LOADER, "https://mfe.brevo.com/spa-mfe.app.5d16.js") == [
        "https://mfe.brevo.com/spa-mfe.99.0e25.js",
        "https://mfe.brevo.com/spa-mfe.422.f565.js",
    ]


def test_internal_hosts_keeps_api_hosts_and_drops_static_ones():
    assert internal_hosts(BUNDLE, "brevo.com") == {"contacts-api-v2.brevo.com": 1, "crm-backend-api.brevo.com": 1}


def test_discover_follows_scripts_and_chunks_and_counts_hosts_without_any_login():
    pages = {
        "https://app.brevo.com/": SHELL,
        "https://product-homepage.brevo.com/remoteEntryContainer.js": "",
        "https://mfe.brevo.com/spa-mfe.app.5d16.js": LOADER,
        "https://app.brevo.com/static/main.js": "",
        "https://mfe.brevo.com/spa-mfe.99.0e25.js": BUNDLE,
        "https://mfe.brevo.com/spa-mfe.422.f565.js": 'x="https://segments-api.brevo.com/segment"',
    }
    seen: list[str] = []
    def fetch(u: str) -> str:
        seen.append(u)
        return pages.get(u, "")
    r = discover("https://app.brevo.com/", fetch, max_files=50)
    assert r["files"] == 6
    assert r["hosts"] == {"contacts-api-v2.brevo.com": 1, "crm-backend-api.brevo.com": 1, "segments-api.brevo.com": 1}
    assert len(seen) == len(set(seen)), "each file is fetched once"


def test_discover_stops_at_max_files():
    def fetch(u: str) -> str:
        return SHELL
    assert discover("https://app.brevo.com/", fetch, max_files=2)["files"] == 2


def test_crosscheck_says_which_private_actions_call_a_host_seen_in_the_public_js():
    catalog = {"actions": [
        {"id": "contactLists.duplicate", "bindings": [{"kind": "private", "baseUrl": "https://contacts-api-v2.brevo.com", "method": "POST", "pathTemplate": "/lists/duplicate"}]},
        {"id": "x.other", "bindings": [{"kind": "private", "baseUrl": "https://other-api.brevo.com", "method": "GET", "pathTemplate": "/a"}]},
        {"id": "contacts.list", "bindings": [{"kind": "public", "method": "GET", "pathTemplate": "/contacts"}]},
    ]}
    rows = crosscheck(catalog, {"contacts-api-v2.brevo.com": 3})
    assert rows == [
        {"id": "contactLists.duplicate", "call": "POST https://contacts-api-v2.brevo.com/lists/duplicate", "hostInPublicJs": True},
        {"id": "x.other", "call": "GET https://other-api.brevo.com/a", "hostInPublicJs": False},
    ]


def test_cli_discover_js_writes_hosts_and_the_private_crosscheck_next_to_the_catalog(tmp_path, capsys):
    import json
    import httpx
    from brevo_catalog.cli import CliDeps, main
    (tmp_path / "catalog" / "brevo").mkdir(parents=True)
    (tmp_path / "catalog" / "brevo" / "catalog.json").write_text(json.dumps({"product": "brevo", "actions": [
        {"id": "contactLists.duplicate", "bindings": [{"kind": "private", "baseUrl": "https://contacts-api-v2.brevo.com", "method": "POST", "pathTemplate": "/lists/duplicate"}]}]}))
    pages = {"https://app.brevo.com/": SHELL, "https://mfe.brevo.com/spa-mfe.app.5d16.js": LOADER, "https://mfe.brevo.com/spa-mfe.99.0e25.js": BUNDLE}
    asked: list[httpx.Request] = []
    def handler(req: httpx.Request) -> httpx.Response:
        asked.append(req)
        return httpx.Response(200, text=pages.get(str(req.url), ""))
    deps = CliDeps(root=lambda: tmp_path, http=lambda: httpx.Client(transport=httpx.MockTransport(handler)))
    assert main(["discover-js"], deps) == 0
    out = json.loads((tmp_path / "catalog" / "brevo" / "js-discovery.json").read_text())
    assert out["hosts"]["contacts-api-v2.brevo.com"] == 1
    assert out["privateActions"] == [{"id": "contactLists.duplicate", "call": "POST https://contacts-api-v2.brevo.com/lists/duplicate", "hostInPublicJs": True}]
    assert all("cookie" not in r.headers for r in asked), "public files only: no session is ever sent"
    assert "1/1 private actions" in capsys.readouterr().out


def test_cli_discover_js_fails_and_keeps_the_file_when_the_start_page_cannot_be_fetched(tmp_path, capsys):
    """Final review I3 (Python twin): zero hosts from an unreadable shell is not a result."""
    import json
    import httpx
    from brevo_catalog.cli import CliDeps, main
    d = tmp_path / "catalog" / "brevo"
    d.mkdir(parents=True)
    (d / "catalog.json").write_text(json.dumps({"product": "brevo", "actions": []}))
    (d / "js-discovery.json").write_text('{"kept": true}\n')
    deps = CliDeps(root=lambda: tmp_path, http=lambda: httpx.Client(transport=httpx.MockTransport(lambda req: httpx.Response(403, text="blocked"))))
    assert main(["discover-js"], deps) == 1
    assert (d / "js-discovery.json").read_text() == '{"kept": true}\n'
    assert "https://app.brevo.com/" in capsys.readouterr().err
