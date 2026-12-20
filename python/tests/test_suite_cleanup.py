import json

import httpx
from actions import CREATE_CONTACT, GET_CONTACT
from cli_helpers import deps, evidence, make_root
from fakes import FakeClient, reply, text, tool

from brevo_catalog.cli import main
from brevo_catalog.evidence import EvidenceStore, new_run
from brevo_catalog.execute import ExecResult

GONE = set()


def brevo(req):
    p = req.url.path
    if req.method == "DELETE":
        GONE.add(p.rsplit("/", 1)[1])
        return httpx.Response(204)
    if p.startswith("/v3/contacts/") and p != "/v3/contacts/lists":
        ident = p.rsplit("/", 1)[1]
        return httpx.Response(404, json={"code": "document_not_found"}) if ident in GONE else httpx.Response(200, json={"email": ident, "id": 7})
    return httpx.Response(200, json={"lists": []})


def first_messages(client):
    return [r["messages"][0]["content"] for r in client.requests if len(r["messages"]) == 1]


def test_suite_selects_reads_only_by_default(tmp_path, capsys):
    root = make_root(tmp_path)
    client = FakeClient([reply("end_turn", text("RESULT: ok"))] * 4)
    assert main(["suite"], deps(root, brevo, anthropic=lambda: client)) == 0
    prompts = first_messages(client)
    assert len(prompts) == 4 and not any("createContact" in p or "deleteContact" in p for p in prompts)
    assert all('"mc-test-"' in p and "RESULT: ok" in p for p in prompts)
    assert "[1/4]" in capsys.readouterr().out
    assert (root / "catalog" / "brevo" / "PYTHON_REPLAY.md").is_file()


def test_suite_blocks_writes_without_flag(tmp_path, capsys):
    root, seen = make_root(tmp_path), []
    client = FakeClient([reply("tool_use", tool("t1", "execute_action", {"action_id": "contacts.createContact", "params": {"email": "mc-test-9@example.com"}})),
                         reply("end_turn", text("RESULT: failed - blocked"))])
    main(["suite", "--actions", "contacts.createContact"], deps(root, brevo, seen=seen, anthropic=lambda: client))
    assert seen == [] and evidence(root) == []
    assert "BLOCKED" in client.requests[1]["messages"][-1]["content"][0]["content"]
    assert "not executed" in capsys.readouterr().out


def test_suite_one_chat_per_action(tmp_path):
    root = make_root(tmp_path)
    client = FakeClient([
        reply("tool_use", tool("a", "execute_action", {"action_id": "contacts.getLists", "params": {}})), reply("end_turn", text("RESULT: ok")),
        reply("tool_use", tool("b", "execute_action", {"action_id": "contacts.getContactInfo", "params": {"identifier": "x"}})), reply("end_turn", text("RESULT: ok")),
    ])
    main(["suite", "--actions", "contacts.getLists,contacts.getContactInfo"], deps(root, brevo, anthropic=lambda: client))
    runs = evidence(root)
    assert len(runs) == 2 and len({r["chatId"] for r in runs}) == 2 and all(r["mode"] == "suite" for r in runs)


def _seed(root):
    s = EvidenceStore(root / "catalog" / "brevo" / "replays-python")
    ok = ExecResult(ok=True, status=201, binding="public", request={}, body={"id": 7}, truncated=False, raw_body={"id": 7})
    bad = ExecResult(ok=False, status=400, binding="public", request={}, body=None, truncated=False)
    runs = {
        "mine": new_run(CREATE_CONTACT, {"email": "mc-test-1@example.com"}, ok, chat_id="c", mode="agent", known=[]),
        "eduardo": new_run(CREATE_CONTACT, {"email": "eduardo@example.com"}, ok, chat_id="c", mode="agent", known=[]),
        "pseudonym": new_run(CREATE_CONTACT, {"email": "user-1@example.com"}, ok, chat_id="c", mode="agent", known=[]),
        "real": new_run(CREATE_CONTACT, {"email": "someone@corp.io", "name": "Real Person"}, ok, chat_id="c", mode="agent", known=[]),
        "failed": new_run(CREATE_CONTACT, {"email": "mc-test-2@example.com"}, bad, chat_id="c", mode="agent", known=[]),
        "read": new_run(GET_CONTACT, {"identifier": "mc-test-1@example.com"}, ok, chat_id="c", mode="agent", known=[]),
    }
    for r in runs.values():
        s.save(r)
    return runs


def delete_then_check(ident):
    return [reply("tool_use", tool("d", "execute_action", {"action_id": "contacts.deleteContact", "params": {"identifier": ident}})),
            reply("tool_use", tool("r", "execute_action", {"action_id": "contacts.getContactInfo", "params": {"identifier": ident}})),
            reply("end_turn", text("deleted and checked"))]


def test_cleanup_targets_only_test_data_and_asks_each_time(tmp_path):
    GONE.clear()
    root, seen = make_root(tmp_path), []
    runs = _seed(root)
    client = FakeClient([reply("tool_use", tool("d", "execute_action", {"action_id": "contacts.deleteContact", "params": {"identifier": "mc-test-1@example.com"}})),
                         reply("end_turn", text("not deleted")),
                         reply("tool_use", tool("d", "execute_action", {"action_id": "contacts.deleteContact", "params": {"identifier": "eduardo@example.com"}})),
                         reply("end_turn", text("not deleted"))])
    prompts = []
    main(["cleanup"], deps(root, brevo, seen=seen, anthropic=lambda: client, input=lambda p: (prompts.append(p), "n")[1]))
    targets = first_messages(client)
    assert len(targets) == 2
    assert any(runs["mine"]["runId"] in t for t in targets) and any(runs["eduardo"]["runId"] in t for t in targets)
    assert len(prompts) == 2 and seen == []


def test_cleanup_yes_all_deletes_verifies_and_does_not_repeat(tmp_path, capsys):
    GONE.clear()
    root, seen = make_root(tmp_path), []
    runs = _seed(root)
    client = FakeClient(delete_then_check("mc-test-1@example.com") + delete_then_check("eduardo@example.com"))
    main(["cleanup", "--yes-all"], deps(root, brevo, seen=seen, anthropic=lambda: client))
    assert [r.method for r in seen].count("DELETE") == 2
    by_id = {r["runId"]: r for r in evidence(root)}
    assert by_id[runs["mine"]["runId"]].get("cleanedUp") and by_id[runs["eduardo"]["runId"]].get("cleanedUp")
    deletes = [r for r in by_id.values() if r["actionId"] == "contacts.deleteContact"]
    assert len(deletes) == 2 and all(r.get("verifiedBy") and r["mode"] == "cleanup" for r in deletes)
    assert "deleted and verified: 2" in capsys.readouterr().out
    client2 = FakeClient([])
    main(["cleanup", "--yes-all"], deps(root, brevo, anthropic=lambda: client2))
    assert client2.requests == []


def test_test_data_pattern():
    from brevo_catalog.cli import _TEST_DATA
    for yes in ["mc-test-1@example.com", "eduardo@example.com", "MC-TEST list", "a.b+c@example.com", '{"email": "eduardo@example.com"}']:
        assert _TEST_DATA.search(yes), yes
    for no in ["user-1@example.com", "user-12@example.com", '{"email": "user-3@example.com"}', "someone@corp.io", "eduardo@example.com.br", "x@example.org"]:
        assert not _TEST_DATA.search(no), no


def test_cleanup_prompt_names_the_created_object_not_its_resource(tmp_path):
    # A duplicated list has resource "contacts": "Delete the contacts created by…" could make the model delete contacts.
    GONE.clear()
    root = make_root(tmp_path)
    _seed(root)
    client = FakeClient([reply("end_turn", text("nothing")), reply("end_turn", text("nothing"))])
    main(["cleanup"], deps(root, brevo, anthropic=lambda: client, input=lambda p: "n"))
    for t in first_messages(client):
        assert f'Undo "{CREATE_CONTACT["name"]}"' in t
        assert "delete exactly the one object that run created, nothing else" in t
        assert "Delete the contacts" not in t
