import json

import httpx
from actions import ALL, VAULT
from cli_helpers import deps as cli_deps, evidence, make_root
from fakes import FakeClient, history_is_valid, reply, text, tool

from brevo_catalog.agent import TOOLS, AgentDeps, describe, new_chat, run_turn, search, system_prompt
from brevo_catalog.catalog import Catalog, find_root, load_catalog
from brevo_catalog.cli import main
from brevo_catalog.evidence import EvidenceStore
from brevo_catalog.execute import execute_action
from brevo_catalog.vault import Vault

EDUARDO = "eduardo@example.com"


def brevo(req):
    p = req.url.path
    if p == "/v3/contacts/lists":
        return httpx.Response(200, json={"lists": [{"id": 2, "name": "Newsletter"}, {"id": 3, "name": "VIP"}]})
    if req.method == "POST" and p == "/v3/contacts":
        return httpx.Response(201, json={"id": 42})
    if p == f"/v3/contacts/{EDUARDO}":
        return httpx.Response(200, json={"id": 42, "email": EDUARDO, "listIds": [2]})
    return httpx.Response(404, json={"code": "not_found"})


def make_deps(tmp_path, replies, approve=lambda a, p, b=None: True, seen=None):
    events, store = [], EvidenceStore(tmp_path / "ev")

    def h(req):
        if seen is not None:
            seen.append(req)
        return brevo(req)
    http = httpx.Client(transport=httpx.MockTransport(h))
    d = AgentDeps(client=FakeClient(replies), catalog=Catalog("brevo", "now", ALL),
                  exec=lambda a, p, prefer=None: execute_action(a, p, vault=Vault(VAULT), prefer=prefer, http=http),
                  approve=approve, emit=events.append, evidence=store, secrets=lambda: list(VAULT.values()))
    return d, events, store


EDUARDO_REPLIES = [
    reply("tool_use", tool("t1", "search_catalog", {"query": "lists"})),
    reply("tool_use", tool("t2", "execute_action", {"action_id": "contacts.getLists", "params": {}})),
    reply("tool_use", text("Creating the contact."), tool("t3", "execute_action", {"action_id": "contacts.createContact", "params": {"email": EDUARDO, "listIds": [2]}})),
    reply("tool_use", tool("t4", "execute_action", {"action_id": "contacts.getContactInfo", "params": {"identifier": EDUARDO}})),
    reply("end_turn", text("Created contact 42 and added it to Newsletter (list 2); checked with getContactInfo.")),
]


def test_eduardo_flow(tmp_path):
    d, events, store = make_deps(tmp_path, EDUARDO_REPLIES)
    chat = new_chat("brevo")
    run_turn(chat, "Create a contact for Eduardo (eduardo@example.com) and add him to the Newsletter list.", d)
    runs = store.list()
    # Runs saved in the same millisecond tie on "at" and then sort by a random runId, so compare the set, not the order.
    assert sorted(r["actionId"] for r in runs) == ["contacts.createContact", "contacts.getContactInfo", "contacts.getLists"]
    create = next(r for r in runs if r["actionId"] == "contacts.createContact")
    assert create["verifiedBy"]["actionId"] == "contacts.getContactInfo" and create["mode"] == "agent" and create["runtime"] == "python"
    assert any(e["type"] == "verified" for e in events) and events[-1]["type"] == "done"
    assert history_is_valid(chat.messages)
    kw = d.client.requests[0]
    assert kw["model"] == "claude-opus-5-5" and kw["fallbacks"] == "default" and kw["betas"] == ["server-side-fallback-2026-07-01"]
    assert kw["output_config"] == {"effort": "medium"} and kw["cache_control"] == {"type": "ephemeral"} and kw["max_tokens"] == 16000
    assert kw["tools"] == TOOLS and "catalog of business actions" in kw["system"]


def test_declined_delete_sends_nothing_and_history_stays_valid(tmp_path):
    seen = []
    d, events, store = make_deps(tmp_path, [
        reply("tool_use", tool("t1", "execute_action", {"action_id": "contacts.deleteContact", "params": {"identifier": EDUARDO}})),
        reply("end_turn", text("OK, not deleted.")),
    ], approve=lambda a, p, b=None: False, seen=seen)
    chat = new_chat("brevo")
    run_turn(chat, "delete eduardo", d)
    assert seen == [] and store.list() == []
    result = d.client.requests[1]["messages"][-1]["content"][0]
    assert result["is_error"] and "declined" in result["content"]
    assert any(e["type"] == "approval_required" for e in events)
    assert history_is_valid(chat.messages)


def test_cut_off_reply_gets_error_results_and_next_turn_works(tmp_path):
    d, events, _ = make_deps(tmp_path, [
        reply("max_tokens", tool("t1", "execute_action", {"action_id": "contacts.getLists", "params": {}})),
        reply("end_turn", text("done")),
    ])
    chat = new_chat("brevo")
    run_turn(chat, "list lists", d)
    assert any(e["type"] == "error" and "token limit" in e["message"] for e in events)
    assert history_is_valid(chat.messages)
    run_turn(chat, "again", d)
    assert history_is_valid(d.client.requests[1]["messages"])


def test_refusal_stops(tmp_path):
    seen = []
    d, events, store = make_deps(tmp_path, [reply("refusal")], seen=seen)
    run_turn(new_chat("brevo"), "x", d)
    assert seen == [] and events[-1] == {"type": "error", "message": "The model declined this request."}


def test_pause_turn_continues(tmp_path):
    d, events, _ = make_deps(tmp_path, [reply("pause_turn", text("thinking")), reply("end_turn", text("done"))])
    run_turn(new_chat("brevo"), "x", d)
    assert len(d.client.requests) == 2 and events[-1]["type"] == "done"


def test_validation_and_unknown_action_are_not_recorded(tmp_path):
    d, events, store = make_deps(tmp_path, [
        reply("tool_use", tool("t1", "execute_action", {"action_id": "contacts.createContact", "params": {}}), tool("t2", "describe_action", {"action_id": "nope"})),
        reply("end_turn", text("done")),
    ])
    chat = new_chat("brevo")
    run_turn(chat, "x", d)
    assert store.list() == []
    results = d.client.requests[1]["messages"][-1]["content"]
    assert "VALIDATION" in results[0]["content"] and "Unknown action_id" in results[1]["content"]
    assert history_is_valid(chat.messages)


def test_tool_exception_becomes_error_result(tmp_path):
    d, events, _ = make_deps(tmp_path, [reply("tool_use", tool("t1", "execute_action", {"action_id": "contacts.getLists", "params": {}})), reply("end_turn", text("ok"))])
    d.exec = lambda a, p, prefer=None: (_ for _ in ()).throw(RuntimeError("boom"))
    chat = new_chat("brevo")
    run_turn(chat, "x", d)
    assert "Tool failed: boom" in d.client.requests[1]["messages"][-1]["content"][0]["content"]


def test_search_real_catalog():
    cat = load_catalog(find_root())
    top = [r["id"] for r in search(cat.actions, "create contact")[:3]]
    assert "contacts.createContact" in top
    assert search(cat.actions, "add contact to list", limit=8)
    assert search(cat.actions, "zzzz qqqq") == []
    assert all(r["visibility"] == "private" for r in search(cat.actions, "contact", visibility="private"))


def test_describe_shape():
    from actions import CREATE_CONTACT
    d = describe(CREATE_CONTACT)
    assert d["bindings"][0]["url"] == "https://api.brevo.com/v3/contacts" and d["bindings"][0]["auth"] == "apiKey"
    assert d["bindings"][0]["operationId"] == "x" and d["replay"] == "untested"


def test_system_prompt_counts():
    p = system_prompt("brevo", {"public": 3, "private": 1, "both": 2})
    assert "(5 available)" in p and "(3 available)" in p


def test_cli_agent_once_and_follow_up(tmp_path, capsys):
    root = make_root(tmp_path)
    inputs = []
    replies = [reply("end_turn", text("first answer")), reply("end_turn", text("second answer"))]
    client = FakeClient(replies)

    def fake_input(prompt):
        inputs.append(prompt)
        return "follow up" if len(inputs) == 1 else ""
    d = cli_deps(root, brevo, anthropic=lambda: client, input=fake_input)
    assert main(["agent", "hello"], d) == 0
    out = capsys.readouterr().out
    assert "first answer" in out and "second answer" in out and len(client.requests) == 2
    assert client.requests[1]["messages"][0]["content"] == "hello"  # same conversation

    client2 = FakeClient([reply("end_turn", text("only"))])
    inputs.clear()
    assert main(["agent", "hello", "--once"], cli_deps(root, brevo, anthropic=lambda: client2, input=fake_input)) == 0
    assert inputs == []


def test_cli_agent_approval_prompt(tmp_path, capsys):
    root, seen = make_root(tmp_path), []
    client = FakeClient([
        reply("tool_use", tool("t1", "execute_action", {"action_id": "contacts.deleteContact", "params": {"identifier": EDUARDO}})),
        reply("end_turn", text("done")),
    ])
    prompts = []
    d = cli_deps(root, brevo, seen=seen, anthropic=lambda: client, input=lambda p: (prompts.append(p), "n")[1])
    main(["agent", "delete", "--once"], d)
    assert prompts and "[y/N]" in prompts[0] and "contacts.deleteContact" in prompts[0] and seen == []


def test_search_ranks_the_obvious_action_first():
    cat = load_catalog(find_root())
    for q, want in [("create contact", "contacts.createContact"), ("add contact to list", "contacts.addContactToList"),
                    ("get all lists", "contacts.getLists"), ("delete contact", "contacts.deleteContact")]:
        assert search(cat.actions, q)[0]["id"] == want, q
