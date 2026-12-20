"""brevo-catalog: call Brevo using only the catalog."""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

import httpx

from .catalog import Catalog, find_root, load_catalog
from .evidence import EvidenceStore, evidence_dir, new_run, report_path, write_report
from .request import pick_binding
from .execute import NOT_A_REPLAY, TIMEOUT_S, ExecFn, ExecResult, execute_action, needs_approval, reads_only
from .redact import expand_secrets, redact_value
from .verify import is_verified_by
from .vault import Vault, app_secret, load_env, vault_path


def _open_vault(root: Path) -> Vault:
    return Vault.open(vault_path(root), app_secret(root))


@dataclass
class CliDeps:
    """Things tests replace: where the repo is, the vault, the HTTP client, the model client and terminal input."""
    root: Callable[[], Path] = field(default=find_root)
    vault: Callable[[Path], Vault] = field(default=_open_vault)
    http: Callable[[], httpx.Client] = field(default=lambda: httpx.Client(timeout=TIMEOUT_S))
    anthropic: Callable[[], Any] | None = None
    input: Callable[[str], str] = field(default=input)


class UsageError(Exception):
    """Bad command line input: exit code 2."""


def _json_arg(s: str, name: str) -> dict:
    try:
        v = json.loads(s)
    except ValueError as e:
        raise UsageError(f"{name} is not valid JSON: {e}") from e
    if not isinstance(v, dict):
        raise UsageError(f"{name} must be a JSON object")
    return v


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="brevo-catalog", description=__doc__)
    p.add_argument("--product", default="brevo")
    sub = p.add_subparsers(dest="cmd", required=True)
    ls = sub.add_parser("list", help="list catalog actions")
    ls.add_argument("--visibility", choices=["public", "private", "both"])
    ls.add_argument("--verb")
    run = sub.add_parser("run", help="run one action (no model), optionally verify it with a read")
    run.add_argument("action_id")
    run.add_argument("--params", default="{}", help="JSON object of input values")
    run.add_argument("--binding", choices=["public", "private"])
    run.add_argument("--verify-with", metavar="READ_ACTION_ID")
    run.add_argument("--verify-params", default="{}")
    run.add_argument("--reads-only", action="store_true", help="refuse anything but GET reads before it is sent")
    run.add_argument("--yes", action="store_true", help="approve a delete / send / other action")
    ag = sub.add_parser("agent", help="a fresh agent (our loop + the model) that sees only the catalog tools")
    ag.add_argument("request", help="what you want done, in plain words")
    ag.add_argument("--reads-only", action="store_true")
    ag.add_argument("--once", action="store_true", help="one turn only (no follow-up questions)")
    su = sub.add_parser("suite", help="fresh-agent replay of many actions (reads only unless --writes)")
    su.add_argument("--visibility", choices=["public", "private", "both"])
    su.add_argument("--limit", type=int, default=40)
    su.add_argument("--writes", action="store_true", help="also create/update actions (test data prefixed mc-test-)")
    su.add_argument("--actions", help="comma-separated action ids (any verb)")
    su.add_argument("--binding", choices=["public", "private"])
    js = sub.add_parser("discover-js", help="read the app's public JavaScript (no login) for its internal API hosts; cross-check the private actions")
    js.add_argument("--start", default="https://app.brevo.com/", help="the app shell to start from")
    js.add_argument("--max-files", type=int, default=300)
    cl = sub.add_parser("cleanup", help="delete the mc-test- / @example.com data Python runs created, each delete approved")
    cl.add_argument("--yes-all", action="store_true", help="approve every delete without asking")
    return p


@dataclass
class Session:
    """What every command needs: catalog, vault, an exec function, the evidence store."""
    root: Path
    catalog: Catalog
    vault: Vault
    exec: ExecFn
    store: EvidenceStore
    http: httpx.Client

    def known(self) -> list[str]:
        return expand_secrets(self.vault.values())

    def report(self) -> None:
        write_report(self.store, self.catalog, report_path(self.root, self.catalog.product))


def _session(args: argparse.Namespace, deps: CliDeps, reads_only_: bool) -> Session:
    root = deps.root()
    catalog = load_catalog(root, args.product)
    vault = deps.vault(root)
    http = deps.http()
    fn: ExecFn = lambda a, p, prefer=None: execute_action(a, p, vault=vault, prefer=prefer, http=http)  # noqa: E731
    return Session(root, catalog, vault, reads_only(fn) if reads_only_ else fn, EvidenceStore(evidence_dir(root, args.product)), http)


def _list(args: argparse.Namespace, deps: CliDeps) -> int:
    cat = load_catalog(deps.root(), args.product)
    for a in cat.actions:
        if args.visibility and a["visibility"] != args.visibility:
            continue
        if args.verb and a["verb"] != args.verb:
            continue
        print(f"{a['id']}\t{a['visibility']}\t{a['verb']}\t{a['name']}")
    return 0


def _line(a: dict, r: ExecResult) -> str:
    s = f"{a['id']} [{r.binding}] " + (f"ok ({r.status})" if r.ok else f"failed ({r.status})")
    return s + (f": {r.error['code']}: {r.error['message']}" if r.error else "")


def _run(args: argparse.Namespace, deps: CliDeps) -> int:
    params = _json_arg(args.params, "--params")
    vparams = _json_arg(args.verify_params, "--verify-params")
    s = _session(args, deps, args.reads_only)
    action = s.catalog.get(args.action_id)
    if not action:
        raise UsageError(f"unknown action {args.action_id!r}: see `brevo-catalog list`")
    read = s.catalog.get(args.verify_with) if args.verify_with else None
    if args.verify_with and (not read or read["verb"] != "read"):
        raise UsageError(f"--verify-with must name a read action, got {args.verify_with!r}")
    if needs_approval(action, args.binding) and not args.yes:
        raise UsageError(f"{action['id']} is a {action['verb']} action: rerun with --yes to approve it")

    chat_id, known = str(uuid.uuid4()), s.known()
    r = s.exec(action, params, args.binding)
    if r.error and r.error["code"] in NOT_A_REPLAY:
        print(_line(action, r))
        return 1
    run = new_run(action, params, r, chat_id=chat_id, mode="scripted", known=known)
    s.store.save(run)
    verified = False
    if read and r.ok:
        rr = s.exec(read, vparams, args.binding)
        if not (rr.error and rr.error["code"] in NOT_A_REPLAY):
            read_run = new_run(read, vparams, rr, chat_id=chat_id, mode="scripted", known=known)
            s.store.save(read_run)
            write_ev = {"params": params, "resource": action["resource"], "responseBody": r.raw_body if r.raw_body is not None else r.body, "verb": action["verb"]}
            read_ev = {"body": rr.raw_body if rr.raw_body is not None else rr.body, "resource": read["resource"], "params": vparams, "status": rr.status}
            if (rr.ok or rr.status == 404) and is_verified_by(write_ev, read_ev):
                verified = True
                run["verifiedBy"] = {"runId": read_run["runId"], "actionId": read["id"]}
                s.store.save(run)
        print(_line(read, rr))
    s.report()
    line = _line(action, r)
    if read:
        line += f" — verified by {read['id']}" if verified else f" — not verified by {read['id']}"
    print(line)
    return 0 if r.ok and (not read or verified) else 1


def _anthropic(deps: CliDeps) -> Any:
    if deps.anthropic:
        return deps.anthropic()
    import anthropic  # credentials: `ant auth login` or ANTHROPIC_API_KEY

    return anthropic.Anthropic()


def _printer(e: dict) -> None:
    t = e["type"]
    if t == "text":
        print(e["text"])
    elif t == "tool_call":
        inp = e["input"] if isinstance(e["input"], dict) else {}
        what = inp.get("action_id") or inp.get("query") or ""
        print(f"  → {e['name']} {what}{' [' + inp['binding'] + ']' if inp.get('binding') else ''}")
    elif t == "tool_result" and "runId" in e:
        r = e["result"]
        print(f"    {'ok' if r['ok'] else 'failed'} ({r['status']})" + (f" {r['error']['code']}: {r['error']['message']}" if r.get("error") else ""))
    elif t == "tool_result" and e["isError"]:
        r = e["result"]
        err = r.get("error")
        print(f"    {err['code'] + ': ' + err['message'] if isinstance(err, dict) else err}")
    elif t == "verified":
        print(f"  ✓ verified {e['writeActionId']} by {e['readActionId']}")
    elif t == "error":
        print(f"error: {e['message']}")


def _agent(args: argparse.Namespace, deps: CliDeps) -> int:
    from .agent import new_chat, run_turn

    s = _session(args, deps, args.reads_only)
    errors: list[dict] = []

    def emit(e: dict) -> None:
        if e["type"] == "error":
            errors.append(e)
        _printer(e)

    def approve(a: dict, p: dict, prefer: str | None = None) -> bool:
        answer = deps.input(f"Run {a['name']} ({a['id']}) with {json.dumps(p, ensure_ascii=False)}? [y/N] ")
        return answer.strip().lower() in ("y", "yes")

    d = _agent_deps(s, deps, emit=emit, approve=approve, mode="agent")
    chat, text = new_chat(s.catalog.product), args.request
    try:
        while True:
            errors.clear()
            run_turn(chat, text, d)
            if args.once:
                break
            try:
                text = deps.input("> ")
            except EOFError:
                break
            if not text.strip():
                break
    finally:
        s.report()
    return 1 if errors else 0


def _agent_deps(s: Session, deps: CliDeps, emit: Callable[[dict], None], approve: Callable[[dict, dict, str | None], bool], mode: str) -> Any:
    from .agent import AgentDeps

    return AgentDeps(client=_anthropic(deps), catalog=s.catalog, exec=s.exec, approve=approve, emit=emit, evidence=s.store, secrets=s.vault.values, mode=mode)


def _suite(args: argparse.Namespace, deps: CliDeps) -> int:
    """Port of scripts/replay-suite.ts: a NEW chat per action, catalog tools only, nothing approved."""
    from .agent import new_chat, run_turn

    s = _session(args, deps, reads_only_=not args.writes)
    only = args.actions.split(",") if args.actions else None
    allowed = {"read", "create", "update"} if args.writes else {"read"}

    def rank(a: dict) -> int:
        return (1 if a["visibility"] == "public" else 0) + (0 if a["replay"]["status"] == "untested" else 2)

    selected = [a for a in s.catalog.actions if (a["id"] in only if only else a["verb"] in allowed and (not args.visibility or a["visibility"] == args.visibility))]
    selected = sorted(selected, key=rank)
    if not only:
        selected = selected[: args.limit]
    print(f"Replaying {len(selected)} actions with fresh agents…")
    for i, a in enumerate(selected, 1):
        chat = new_chat(s.catalog.product)
        b = args.binding if args.binding and any(x["kind"] == args.binding for x in a["bindings"]) else "private" if a["visibility"] == "private" else None
        prompt = (f'Using only the catalog, run the action "{a["name"]}" (action_id {a["id"]}{f", binding {chr(34)}{b}{chr(34)}" if b else ""}). '
                  "If it needs ids or other inputs, look them up with read actions first, or pick sensible test values. "
                  'For anything you create, use names prefixed "mc-test-" and emails at example.com. After a write, verify it with a read action. '
                  'Finish with one line: "RESULT: ok" or "RESULT: failed - <reason>".')
        said: list[str] = []
        errors: list[str] = []

        def emit(e: dict) -> None:
            if e["type"] == "text":
                said.append(e["text"])
            elif e["type"] == "error":
                errors.append(e["message"])
        run_turn(chat, prompt, _agent_deps(s, deps, emit=emit, approve=lambda x, p, b: False, mode="suite"))
        runs = [r for r in chat.runs if r["actionId"] == a["id"]]
        run = next((r for r in runs if r.get("verifiedBy")), None) or next((r for r in runs if r["ok"]), None) or (runs[-1] if runs else None)
        last = next((ln for t in reversed(said) for ln in reversed(t.splitlines()) if ln.strip()), "")
        # Committed: only the verdict. "RESULT: ok - found <someone>" would put account data in the evidence, and a
        # failure reason is redacted like the rest of the run.
        verdict = next((ln.strip() for t in reversed(said) for ln in reversed(t.splitlines()) if ln.strip().startswith("RESULT:")), "")
        if run and verdict:
            run["agentLastLine"] = "RESULT: ok" if re.match(r"RESULT:\s*ok\b", verdict) else redact_value(verdict, s.known())
            s.store.save(run)
        mark = " ✓" if run and (run.get("verifiedBy") or (run["ok"] and a["verb"] == "read")) else ""
        why = f" (error: {errors[-1]})" if errors else f" ({last})" if last and not run else ""
        print(f"[{i}/{len(selected)}] {a['id']}: {('ok' if run['ok'] else 'failed') if run else 'not executed'}{mark}{why}")
    s.report()
    return 0


# Test data created by these runs: mc-test- names or example.com emails. user-N@example.com is what redaction turns a
# REAL email into, so it never counts.
_TEST_DATA = re.compile(r"mc-test|(?<![\w.+-])(?!user-\d+@)[A-Za-z0-9._%+-]+@example\.com(?![\w-]|\.[A-Za-z0-9])", re.I)


def _cleanup(args: argparse.Namespace, deps: CliDeps) -> int:
    from .agent import new_chat, run_turn

    s = _session(args, deps, reads_only_=False)
    targets = []
    for r in s.store.list():
        a = s.catalog.get(r["actionId"])
        if a and a["verb"] == "create" and r["ok"] and not r.get("cleanedUp") and _TEST_DATA.search(json.dumps(r["params"], ensure_ascii=False)):
            targets.append((r, a))
    print(f"{len(targets)} test-data creates to clean up")

    def approve(a: dict, p: dict, prefer: str | None = None) -> bool:
        # --yes-all covers deletes only: a send or "other" call still asks (the cleanup agent is not otherwise constrained).
        # The binding is the one the agent asked for: an "other" action may DELETE on one binding and POST on another.
        if args.yes_all and (a["verb"] == "delete" or pick_binding(a, prefer)["method"] == "DELETE"):
            return True
        return deps.input(f"Run {a['name']} ({a['id']}) with {json.dumps(p, ensure_ascii=False)}? [y/N] ").strip().lower() in ("y", "yes")

    verified = unverified = 0
    for r, a in targets:
        chat = new_chat(s.catalog.product)
        # Name the action, not its resource: a duplicated list's resource is "contacts", and "delete the contacts" reads as contacts.
        prompt = (f"Undo \"{a['name']}\" from run {r['runId']} (action {a['id']}, params: {json.dumps(r['params'], ensure_ascii=False)}): "
                  "delete exactly the one object that run created, nothing else. "
                  "Look it up first, delete it, then verify the delete with a read that looks it up. If it is already gone, say so.")
        run_turn(chat, prompt, _agent_deps(s, deps, emit=_printer, approve=approve, mode="cleanup"))
        deletes = [x for x in chat.runs if x["ok"] and (s.catalog.get(x["actionId"]) or {}).get("verb") == "delete"]
        if any(x.get("verifiedBy") for x in deletes):
            verified += 1
            r["cleanedUp"] = {"chatId": chat.id, "deleteRunId": next(x for x in deletes if x.get("verifiedBy"))["runId"]}
            s.store.save(r)
        elif deletes:
            unverified += 1
    s.report()
    print(f"deleted and verified: {verified} · deleted, not verified: {unverified} · not deleted: {len(targets) - verified - unverified}")
    return 0


def _load_dotenv(deps: CliDeps) -> None:
    """Like the TS app's loadEnv: the repo's .env fills in variables (ANTHROPIC_API_KEY, MODEL, APP_SECRET...) not already set."""
    try:
        root = deps.root()
    except FileNotFoundError:
        return
    for k, v in load_env(root / ".env").items():
        os.environ.setdefault(k, v)


def _discover_js(args: argparse.Namespace, deps: CliDeps) -> int:
    from .js_discovery import crosscheck, discover
    root = deps.root()
    cat_file = root / "catalog" / args.product / "catalog.json"
    catalog = json.loads(cat_file.read_text(encoding="utf-8"))
    failed: dict[str, str] = {}
    with deps.http() as http:
        def fetch(u: str) -> str:
            try:
                r = http.get(u, headers={"user-agent": "Mozilla/5.0 (catalog discovery)"}, follow_redirects=True)
            except (httpx.HTTPError, httpx.InvalidURL) as e:
                failed[u] = type(e).__name__
                return ""
            if r.status_code != 200:
                failed[u] = f"HTTP {r.status_code}"
                return ""
            return r.text
        found = discover(args.start, fetch, max_files=args.max_files)
    if args.start in failed:
        print(f"Could not read the app's start page {args.start} ({failed[args.start]}). The JavaScript read needs it; "
              "check the network and run it again. The last js-discovery.json was kept.", file=sys.stderr)
        return 1
    if failed:
        print(f"warning: {len(failed)} of {found['files']} JS files could not be fetched; hosts only they name are missing.", file=sys.stderr)
    rows = crosscheck(catalog, found["hosts"])
    out = {**found, "privateActions": rows}
    (cat_file.parent / "js-discovery.json").write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")
    seen = sum(r["hostInPublicJs"] for r in rows)
    print(f"{found['files']} public JS files, {len(found['hosts'])} internal API hosts; "
          f"{seen}/{len(rows)} private actions call a host named in that code -> {cat_file.parent / 'js-discovery.json'}")
    return 0


def main(argv: list[str] | None = None, deps: CliDeps | None = None) -> int:
    args = _parser().parse_args(argv)
    deps = deps or CliDeps()
    _load_dotenv(deps)
    handlers = {"list": _list, "run": _run, "agent": _agent, "suite": _suite, "cleanup": _cleanup, "discover-js": _discover_js}
    try:
        return handlers[args.cmd](args, deps)
    except UsageError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2


def entry() -> None:
    # A Windows console or pipe may not take every character in names and agent replies: replace rather than crash.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass
    sys.exit(main())
