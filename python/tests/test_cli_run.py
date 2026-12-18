import json

import httpx
from cli_helpers import deps, evidence, make_root

from brevo_catalog.cli import main

EMAIL = "mc-test-1@example.com"


def brevo(req):
    if req.method == "POST" and req.url.path == "/v3/contacts":
        return httpx.Response(201, json={"id": 42})
    if req.method == "GET" and req.url.path.startswith("/v3/contacts/"):
        ident = req.url.path.rsplit("/", 1)[1]
        return httpx.Response(200, json={"id": 42, "email": EMAIL}) if ident == EMAIL else httpx.Response(200, json={"id": 1, "email": "someone@example.com"})
    return httpx.Response(404, json={"code": "not_found"})


def run(root, argv, seen=None, handler=brevo):
    return main(["run", *argv], deps(root, handler, seen))


def test_create_verified_by_read(tmp_path, capsys):
    root = make_root(tmp_path)
    code = run(root, ["contacts.createContact", "--params", json.dumps({"email": EMAIL}), "--verify-with", "contacts.getContactInfo", "--verify-params", json.dumps({"identifier": EMAIL})])
    out = capsys.readouterr().out
    assert code == 0, out
    runs = evidence(root)
    assert len(runs) == 2 and len({r["chatId"] for r in runs}) == 1
    write = next(r for r in runs if r["actionId"] == "contacts.createContact")
    assert write["verifiedBy"]["actionId"] == "contacts.getContactInfo" and write["mode"] == "scripted" and write["freshAgent"] is False
    assert "contacts.createContact [public] ok (201) — verified by contacts.getContactInfo" in out
    assert (root / "catalog" / "brevo" / "PYTHON_REPLAY.md").is_file()


def test_read_without_the_value_does_not_verify(tmp_path, capsys):
    root = make_root(tmp_path)
    code = run(root, ["contacts.createContact", "--params", json.dumps({"email": EMAIL}), "--verify-with", "contacts.getContactInfo", "--verify-params", json.dumps({"identifier": "other@example.com"})])
    assert code == 1
    assert not any(r.get("verifiedBy") for r in evidence(root))
    assert "not verified" in capsys.readouterr().out


def test_delete_needs_yes(tmp_path, capsys):
    root, seen = make_root(tmp_path), []
    assert run(root, ["contacts.deleteContact", "--params", json.dumps({"identifier": EMAIL})], seen) == 2
    assert seen == [] and "--yes" in capsys.readouterr().err
    assert run(root, ["contacts.deleteContact", "--params", json.dumps({"identifier": EMAIL}), "--yes"], seen) == 1  # mock answers 404
    assert len(seen) == 1 and seen[0].method == "DELETE"


def test_reads_only_blocks_writes(tmp_path, capsys):
    root, seen = make_root(tmp_path), []
    assert run(root, ["contacts.createContact", "--params", json.dumps({"email": EMAIL}), "--reads-only"], seen) == 1
    assert seen == [] and evidence(root) == [] and "BLOCKED" in capsys.readouterr().out


def test_validation_error_records_nothing(tmp_path, capsys):
    root = make_root(tmp_path)
    assert run(root, ["contacts.createContact", "--params", "{}"]) == 1
    assert evidence(root) == [] and "VALIDATION" in capsys.readouterr().out


def test_bad_input(tmp_path, capsys):
    root = make_root(tmp_path)
    assert run(root, ["nope.nope", "--params", "{}"]) == 2
    assert run(root, ["contacts.createContact", "--params", "{not json"]) == 2
    assert run(root, ["contacts.createContact", "--params", "{}", "--verify-with", "contacts.createContact"]) == 2  # verify must be a read
    err = capsys.readouterr().err
    assert "unknown action" in err and "JSON" in err and "read action" in err


def test_empty_201_then_verify(tmp_path):
    root = make_root(tmp_path)

    def h(req):
        if req.method == "POST":
            return httpx.Response(204)
        return httpx.Response(200, json={"email": EMAIL, "listIds": [2]})
    code = run(root, ["contacts.addContactToList", "--params", json.dumps({"listId": 2, "emails": [EMAIL]}), "--verify-with", "contacts.getContactInfo", "--verify-params", json.dumps({"identifier": "x"})], handler=h)
    assert code == 0


def test_verified_by_points_at_the_read_run(tmp_path):
    root = make_root(tmp_path)
    run(root, ["contacts.createContact", "--params", json.dumps({"email": EMAIL}), "--verify-with", "contacts.getContactInfo", "--verify-params", json.dumps({"identifier": EMAIL})])
    runs = {r["runId"]: r for r in evidence(root)}
    write = next(r for r in runs.values() if r["actionId"] == "contacts.createContact")
    assert runs[write["verifiedBy"]["runId"]]["actionId"] == "contacts.getContactInfo"
