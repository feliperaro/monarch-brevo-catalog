"""Fixes from the final whole-branch review, each pinned by a test written before the fix."""
import json
import subprocess
from pathlib import Path

import httpx
from actions import BOTH_LISTS, CREATE_CONTACT, GET_CONTACT, PRIVATE_LISTS, VAULT
from cli_helpers import deps, evidence, make_root
from fakes import FakeClient, reply, text, tool

from brevo_catalog.agent import search
from brevo_catalog.cli import main
from brevo_catalog.evidence import EvidenceStore, new_run
from brevo_catalog.execute import ExecResult, execute_action
from brevo_catalog.vault import Vault

REPO = Path(__file__).resolve().parents[2]


# 1. Running from the repo root
def test_npm_script_runs_the_cli_from_the_repo_root():
    scripts = json.loads((REPO / "package.json").read_text(encoding="utf-8"))["scripts"]
    assert scripts.get("py") == "uv run --project python brevo-catalog"
    out = subprocess.run(["uv", "run", "--project", "python", "brevo-catalog", "list", "--verb", "delete"], cwd=REPO, capture_output=True, text=True, encoding="utf-8")
    assert out.returncode == 0 and "contacts.deleteContact" in out.stdout


# 2a. The root .env feeds the Anthropic client and MODEL, as the TS app's loadEnv does
def test_dotenv_values_reach_the_agent(tmp_path, monkeypatch):
    for k in ("MODEL", "ANTHROPIC_API_KEY", "APP_SECRET"):  # setenv first so undo removes what .env loads
        monkeypatch.setenv(k, "x")
        monkeypatch.delenv(k)
    root = make_root(tmp_path)
    (root / ".env").write_text("APP_SECRET=" + "ab" * 32 + "\nMODEL=claude-test-model\nANTHROPIC_API_KEY=sk-test-fake\n", encoding="utf-8")
    client = FakeClient([reply("end_turn", text("hi"))])
    seen_env = {}

    def make_client():
        import os
        seen_env["key"] = os.environ.get("ANTHROPIC_API_KEY")
        return client
    main(["agent", "hello", "--once"], deps(root, lambda q: httpx.Response(200), anthropic=make_client))
    assert client.requests[0]["model"] == "claude-test-model" and seen_env["key"] == "sk-test-fake"


def test_real_env_wins_over_dotenv(tmp_path, monkeypatch):
    monkeypatch.setenv("MODEL", "from-env")
    for k in ("ANTHROPIC_API_KEY", "APP_SECRET"):
        monkeypatch.setenv(k, "x")
        monkeypatch.delenv(k)
    root = make_root(tmp_path)
    (root / ".env").write_text("MODEL=from-dotenv\n", encoding="utf-8")
    client = FakeClient([reply("end_turn", text("hi"))])
    main(["agent", "hello", "--once"], deps(root, lambda q: httpx.Response(200), anthropic=lambda: client))
    assert client.requests[0]["model"] == "from-env"


# 2b. suite shows why an action was not executed, and keeps the agent's RESULT line
def test_suite_prints_errors_and_reports_the_result_line(tmp_path, capsys):
    root = make_root(tmp_path)

    class Broken:
        def __init__(self):
            self.beta = type("B", (), {"messages": type("M", (), {"create": staticmethod(self._boom)})()})()

        @staticmethod
        def _boom(**kw):
            raise RuntimeError("authentication failed: no credentials")
    main(["suite", "--actions", "contacts.getLists"], deps(root, lambda q: httpx.Response(200), anthropic=Broken))
    assert "authentication failed: no credentials" in capsys.readouterr().out

    client = FakeClient([reply("tool_use", tool("a", "execute_action", {"action_id": "contacts.getLists", "params": {}})),
                         reply("end_turn", text("Listed them.\nRESULT: ok"))])
    main(["suite", "--actions", "contacts.getLists"], deps(root, lambda q: httpx.Response(200, json={"lists": []}), anthropic=lambda: client))
    report = (root / "catalog" / "brevo" / "PYTHON_REPLAY.md").read_text(encoding="utf-8")
    assert "RESULT: ok" in report and evidence(root)[0]["agentLastLine"] == "RESULT: ok"


# 3. cleanup --yes-all approves deletes only
def test_cleanup_yes_all_still_asks_before_a_send(tmp_path):
    root, seen, prompts = make_root(tmp_path), [], []
    s = EvidenceStore(root / "catalog" / "brevo" / "replays-python")
    ok = ExecResult(ok=True, status=201, binding="public", request={}, body={"id": 7}, truncated=False, raw_body={"id": 7})
    s.save(new_run(CREATE_CONTACT, {"email": "mc-test-1@example.com"}, ok, chat_id="c", mode="agent", known=[]))
    client = FakeClient([reply("tool_use", tool("s", "execute_action", {"action_id": "smtp.sendTestTemplate", "params": {"templateId": 1}})),
                         reply("end_turn", text("done"))])
    main(["cleanup", "--yes-all"], deps(root, lambda q: httpx.Response(204), seen=seen, anthropic=lambda: client,
                                         input=lambda p: (prompts.append(p), "n")[1]))
    assert seen == [] and len(prompts) == 1 and "smtp.sendTestTemplate" in prompts[0]


# 4. search keeps "both" actions under a public/private filter, like server/catalog/search.ts
def test_search_visibility_filter_keeps_both():
    acts = [GET_CONTACT, PRIVATE_LISTS, BOTH_LISTS]
    assert "contacts.getFolders" in [r["id"] for r in search(acts, "folders", visibility="public")]
    assert "contacts.getFolders" in [r["id"] for r in search(acts, "folders", visibility="private")]
    assert [r["id"] for r in search(acts, "contact", visibility="both")] == ["contacts.getFolders"]


# 5. cookies Brevo sets never ride along on later calls: only the catalog and the saved session count
def test_response_cookies_are_not_replayed():
    seen = []

    def h(req):
        seen.append(req)
        return httpx.Response(200, json={}, headers={"set-cookie": "__cf_bm=abc; Domain=.brevo.com; Path=/; Secure"})
    http = httpx.Client(transport=httpx.MockTransport(h))
    v = Vault(VAULT)
    execute_action(GET_CONTACT, {"identifier": "x"}, vault=v, http=http)
    execute_action(GET_CONTACT, {"identifier": "y"}, vault=v, http=http)
    execute_action(PRIVATE_LISTS, {}, vault=v, http=http)
    assert "cookie" not in seen[1].headers
    assert "__cf_bm" not in seen[2].headers.get("cookie", "")


# PR #3 review: the agent's last line is committed, so it keeps only the RESULT verdict, redacted
def test_suite_commits_only_the_redacted_result_line(tmp_path):
    from actions import GET_LISTS
    root = make_root(tmp_path)
    found = "Found maria.silva@gmail.com (Maria Silva).\nRESULT: ok - found maria.silva@gmail.com (Maria Silva)"
    for verdict, expected in ((found, "RESULT: ok"), ("Hmm.\nRESULT: failed - VALIDATION for maria.silva@gmail.com", "RESULT: failed - VALIDATION for user-1@example.com")):
        client = FakeClient([reply("tool_use", tool("a", "execute_action", {"action_id": "contacts.getLists", "params": {}})),
                             reply("end_turn", text(verdict))])
        main(["suite", "--actions", GET_LISTS["id"]], deps(root, lambda q: httpx.Response(200, json={"lists": []}), anthropic=lambda: client))
        last = sorted(evidence(root), key=lambda r: r["at"])[-1]["agentLastLine"]
        assert last == expected
    committed = (root / "catalog" / "brevo" / "PYTHON_REPLAY.md").read_text(encoding="utf-8") + json.dumps(evidence(root))
    assert "maria" not in committed.lower()


# PR #3 review: --yes-all looks at the binding the agent actually runs, not the default one
def test_cleanup_yes_all_asks_for_a_non_delete_binding(tmp_path):
    from actions import action, binding
    other = action("web.contacts.purgeOld", "other", method="DELETE", pathTemplate="/contacts/old")
    other["bindings"].append(binding(kind="private", method="POST", baseUrl="https://app.brevo.com", pathTemplate="/api/contacts/old/run",
                                     auth={"type": "session", "ref": "brevo:storageState", "headers": []}, source={"type": "capture", "captureIds": ["c"]}))
    other["visibility"] = "both"
    root, seen, prompts = make_root(tmp_path, actions=[CREATE_CONTACT, other]), [], []
    s = EvidenceStore(root / "catalog" / "brevo" / "replays-python")
    ok = ExecResult(ok=True, status=201, binding="public", request={}, body={"id": 7}, truncated=False, raw_body={"id": 7})
    s.save(new_run(CREATE_CONTACT, {"email": "mc-test-1@example.com"}, ok, chat_id="c", mode="agent", known=[]))
    client = FakeClient([reply("tool_use", tool("p", "execute_action", {"action_id": other["id"], "params": {}, "binding": "private"})),
                         reply("end_turn", text("done"))])
    main(["cleanup", "--yes-all"], deps(root, lambda q: httpx.Response(204), seen=seen, anthropic=lambda: client,
                                         input=lambda p: (prompts.append(p), "n")[1]))
    assert seen == [] and len(prompts) == 1 and other["id"] in prompts[0]
