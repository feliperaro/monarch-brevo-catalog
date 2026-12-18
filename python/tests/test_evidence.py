from actions import CREATE_CONTACT, GET_CONTACT, PRIVATE_LISTS

from brevo_catalog.catalog import Catalog
from brevo_catalog.evidence import EvidenceStore, evidence_dir, new_run, write_report
from brevo_catalog.execute import MAX_RESULT_CHARS, ExecResult
from brevo_catalog.redact import REDACTED

SECRET = "secret-vault-value-123"


def result(**kw):
    base = dict(ok=True, status=201, binding="public", request={"method": "POST", "url": "https://api.brevo.com/v3/contacts", "headers": {"api-key": REDACTED}},
                body={"id": 42}, truncated=False, raw_body={"id": 42})
    base.update(kw)
    return ExecResult(**base)


def test_new_run_redacts_and_marks_python():
    r = result(raw_body={"id": 42, "note": f"has {SECRET}", **{f"k{i}": i for i in range(3000)}})
    run = new_run(CREATE_CONTACT, {"email": "mc-test-1@example.com", "api_key": "k"}, r, chat_id="c1", mode="agent", known=[SECRET])
    assert run["runtime"] == "python" and run["mode"] == "agent" and run["freshAgent"] is True
    assert run["actionId"] == "contacts.createContact" and run["chatId"] == "c1" and run["binding"] == "public" and run["ok"] is True
    assert run["params"] == {"email": "mc-test-1@example.com", "api_key": REDACTED}
    body = run["response"]["body"]  # a wide shape is still cut
    assert isinstance(body, str) and SECRET not in body and body.endswith("…[truncated]")
    assert len(body) == MAX_RESULT_CHARS + len("…[truncated]")
    assert run["at"].endswith("Z") and len(run["runId"]) == 36
    assert new_run(CREATE_CONTACT, {}, r, chat_id="c", mode="scripted", known=[])["freshAgent"] is False


def test_stored_answer_is_a_shape_not_the_users_data():
    raw = {"contacts": [{"id": 9, "email": "maria.silva@gmail.com", "attributes": {"FIRSTNAME": "Maria"}}], "count": 1}
    run = new_run(GET_CONTACT, {}, result(status=200, raw_body=raw, body=raw), chat_id="c", mode="agent", known=[])
    assert run["response"]["body"] == {"contacts": [{"id": "<integer>", "email": "<string>", "attributes": {"FIRSTNAME": "<string>"}}], "count": "<integer>"}


def test_text_answer_is_shaped():
    run = new_run(GET_CONTACT, {}, result(status=200, raw_body="<html>Maria Silva</html>", body="<html>Maria Silva</html>"), chat_id="c", mode="agent", known=[])
    assert run["response"]["body"] == "<string>"


def test_empty_body_is_null():
    run = new_run(CREATE_CONTACT, {}, result(body=None, raw_body=None, status=204), chat_id="c", mode="scripted", known=[])
    assert run["response"] == {"status": 204, "body": None}


def test_store_round_trip_and_files_are_lf(tmp_path):
    s = EvidenceStore(tmp_path / "replays-python")
    a = new_run(CREATE_CONTACT, {}, result(), chat_id="c", mode="scripted", known=[])
    b = new_run(GET_CONTACT, {"identifier": "x"}, result(status=200), chat_id="c", mode="scripted", known=[])
    s.save(b)
    s.save(a)
    a["verifiedBy"] = {"runId": b["runId"], "actionId": GET_CONTACT["id"]}
    s.save(a)
    runs = s.list()
    assert {r["runId"] for r in runs} == {a["runId"], b["runId"]}
    assert [r["at"] for r in runs] == sorted(r["at"] for r in runs)
    assert next(r for r in runs if r["runId"] == a["runId"])["verifiedBy"]["actionId"] == GET_CONTACT["id"]
    for f in (tmp_path / "replays-python").iterdir():
        raw = f.read_bytes()
        assert raw.endswith(b"\n") and b"\r" not in raw


def test_report(tmp_path):
    s = EvidenceStore(tmp_path / "replays-python")
    cat = Catalog("brevo", "now", [CREATE_CONTACT, GET_CONTACT, PRIVATE_LISTS])
    w = new_run(CREATE_CONTACT, {}, result(), chat_id="c", mode="agent", known=[])
    rd = new_run(GET_CONTACT, {}, result(status=200), chat_id="c", mode="agent", known=[])
    w["verifiedBy"] = {"runId": rd["runId"], "actionId": GET_CONTACT["id"]}
    pv = new_run(PRIVATE_LISTS, {}, result(binding="private", ok=False, status=500), chat_id="d", mode="suite", known=[])
    for r in (w, rd, pv):
        s.save(r)
    out = tmp_path / "PYTHON_REPLAY.md"
    write_report(s, cat, out)
    text = out.read_text(encoding="utf-8")
    assert text.startswith("# Python client replay report: brevo")
    assert "Runs: 3 · actions run: 3 · ok: 2 · verified writes: 1 · private-binding runs: 1" in text
    assert f"| contacts.createContact (`contacts.createContact`) | public | create | public | agent | ok (201) | `contacts.getContactInfo` | [{w['runId'][:8]}](replays-python/{w['runId']}.json) | - |" in text
    assert "| (read) |" in text and "failed (500)" in text
    assert b"\r" not in out.read_bytes()


def test_evidence_dir(tmp_path):
    assert evidence_dir(tmp_path) == tmp_path / "catalog" / "brevo" / "replays-python"
