"""A fresh agent over the catalog (our loop, the model decides each step): the same tools, rules and loop as server/agent/{tools,prompt,loop}.ts."""
from __future__ import annotations

import json
import os
import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable

from .catalog import Catalog
from .evidence import EvidenceStore, Mode, new_run
from .execute import MAX_RESULT_CHARS, NOT_A_REPLAY, ExecFn, needs_approval
from .redact import expand_secrets
from .verify import is_verified_by

MAX_ITERATIONS = 25


def model() -> str:
    return os.environ.get("MODEL") or "claude-opus-5-5"


TOOLS: list[dict] = [
    {
        "name": "search_catalog",
        "description": "Search the product's action catalog by intent. Returns up to 8 actions with id, name, verb, visibility and a short description.",
        "input_schema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "What the user wants to do, in plain words"},
                "visibility": {"type": "string", "enum": ["public", "private", "both"], "description": "Optional filter"},
            },
            "required": ["query"],
        },
    },
    {
        "name": "describe_action",
        "description": "Get one action's full definition: input schema per binding (public API and/or private web-app request) and capture evidence ids.",
        "input_schema": {"type": "object", "properties": {"action_id": {"type": "string"}}, "required": ["action_id"]},
    },
    {
        "name": "execute_action",
        "description": "Execute a catalog action. params must match the binding's input schema (see describe_action). Returns status, the (truncated) response body and a runId.",
        "input_schema": {
            "type": "object",
            "properties": {
                "action_id": {"type": "string"},
                "params": {"type": "object", "description": "Input values keyed by param name"},
                "binding": {"type": "string", "enum": ["public", "private"], "description": "Which binding to use; defaults to public when available"},
            },
            "required": ["action_id", "params"],
        },
    },
]


def system_prompt(product: str, counts: dict[str, int]) -> str:
    return f"""You are an operations agent for the user's {product} account. You act only through a catalog of business actions discovered from {product}:
- public actions use the documented API ({counts['public'] + counts['both']} available)
- private actions replay the signed-in web app's own requests ({counts['private'] + counts['both']} available); "both" actions have both bindings

Tools:
- search_catalog: find actions by what the user wants ("add contact to list", "duplicate campaign"). Always search before acting; try a second phrasing if the first search misses.
- describe_action: get an action's input schema and bindings before you execute it the first time.
- execute_action: run an action with params matching its schema.

Rules:
- Never invent ids. Look them up with a read action (for example list the lists and match "Newsletter" by name) instead of guessing. If nothing matches, say so and ask before creating something new.
- After every write (create, update, delete, send), verify the result with a read action that returns the affected object, and tell the user what you checked.
- Prefer the public binding unless the action is private-only or the user asks for the private one. Pass binding:"private" to force the web-app request.
- If a call fails with VALIDATION, fix the params using the message. With SESSION_EXPIRED or AUTH, stop and tell the user exactly what to reconnect on the Connect page. Do not retry the same failing call more than twice.
- Keep the final answer short: what you did, the ids involved, and how it was verified."""


# ---- catalog tools ----------------------------------------------------------------------------------------------

_STOP = {"a", "an", "the", "to", "of", "for", "in", "on", "with", "my", "and", "or", "from", "by", "all", "into", "his", "her"}


def _tokens(s: str) -> list[str]:
    s = re.sub(r"([a-z])([A-Z])", r"\1 \2", s)  # createContact -> create Contact
    out = []
    for t in re.findall(r"[a-z0-9]+", s.lower()):
        if t in _STOP:
            continue
        out.append(t[:-1] if len(t) > 3 and t.endswith("s") and not t.endswith("ss") else t)
    return out


def summarize(a: dict) -> dict:
    d = a["description"]
    return {"id": a["id"], "name": a["name"], "verb": a["verb"], "visibility": a["visibility"], "resource": a["resource"],
            "description": d[:180] + "…" if len(d) > 180 else d}


def search(actions: list[dict], query: str, visibility: str | None = None, limit: int = 8) -> list[dict]:
    """Token scoring: a word in the action's name counts most, then in its id (after the resource prefix), then its
    resource and tags, then its description."""
    q = _tokens(query)
    scored = []
    for n, a in enumerate(actions):
        # Like server/catalog/search.ts: a "both" action has a public and a private binding, so either filter keeps it.
        if visibility and not (a["visibility"] == visibility or (visibility != "both" and a["visibility"] == "both")):
            continue
        prefix, _, local = a["id"].rpartition(".")
        tiers = [set(_tokens(a["name"])), set(_tokens(local)),
                 set(_tokens(prefix) + _tokens(a["resource"]) + [t for tag in a.get("tags", []) for t in _tokens(tag)]),
                 set(_tokens(a["description"]))]
        score = sum(next((w for w, tier in zip((4, 3, 2, 1), tiers) if t in tier), 0) for t in q)
        if score:
            # Ties: prefer the action whose name the query covers best ("Get all the lists" over "Get balance list").
            coverage = len(tiers[0] & set(q)) / max(len(tiers[0]), 1)
            scored.append((-score, -coverage, len(a["name"]), n, a))
    return [summarize(a) for *_, a in sorted(scored)[:limit]]


def describe(a: dict) -> dict:
    def binding(b: dict) -> dict:
        src = b["source"]
        extra = {"captureIds": src["captureIds"]} if src["type"] == "capture" else {"operationId": src["operationId"], "source": src["type"]}
        return {"kind": b["kind"], "method": b["method"], "url": f"{b['baseUrl']}{b['pathTemplate']}", "auth": b["auth"]["type"], "inputSchema": b["inputSchema"], **extra}
    return {**summarize(a), "description": a["description"], "bindings": [binding(b) for b in a["bindings"]], "replay": a["replay"]["status"]}


# ---- the loop ---------------------------------------------------------------------------------------------------

@dataclass
class Chat:
    id: str
    product: str
    created_at: str
    messages: list = field(default_factory=list)
    runs: list[dict] = field(default_factory=list)
    writes: list[dict] = field(default_factory=list)  # unredacted params of successful writes, in memory only, for verification


def new_chat(product: str) -> Chat:
    return Chat(id=str(uuid.uuid4()), product=product, created_at=datetime.now(timezone.utc).isoformat())


@dataclass
class AgentDeps:
    client: Any
    catalog: Catalog
    exec: ExecFn
    approve: Callable[[dict, dict, str | None], bool]  # action, params, the binding the agent asked for
    emit: Callable[[dict], None]
    evidence: EvidenceStore
    secrets: Callable[[], list[str]] = list
    mode: Mode = "agent"


def _clip(v: Any) -> str:
    s = json.dumps(v, ensure_ascii=False, default=str)
    return s[:MAX_RESULT_CHARS] + "…[truncated]" if len(s) > MAX_RESULT_CHARS + 2000 else s


def _result(tool_use_id: str, v: Any, is_error: bool = False) -> dict:
    out = {"type": "tool_result", "tool_use_id": tool_use_id, "content": _clip(v)}
    if is_error:
        out["is_error"] = True
    return out


def _run_tool(chat: Chat, block: Any, deps: AgentDeps) -> dict:
    inp = block.input if isinstance(block.input, dict) else {}

    def err(message: str) -> dict:
        deps.emit({"type": "tool_result", "id": block.id, "result": {"error": message}, "isError": True})
        return _result(block.id, {"error": message}, True)

    if block.name == "search_catalog":
        results = search(deps.catalog.actions, str(inp.get("query") or ""), inp.get("visibility"), 8)
        result = {"results": results} if results else {"results": [], "hint": "No match. Try other words (resource names like contacts, lists, campaigns, templates, senders)."}
        deps.emit({"type": "tool_result", "id": block.id, "result": result, "isError": False})
        return _result(block.id, result)
    if block.name not in ("describe_action", "execute_action"):
        return err(f"Unknown tool {block.name}")
    action = deps.catalog.get(str(inp.get("action_id") or ""))
    if not action:
        return err(f'Unknown action_id "{inp.get("action_id")}". Call search_catalog to find valid ids.')
    if block.name == "describe_action":
        result = describe(action)
        deps.emit({"type": "tool_result", "id": block.id, "result": result, "isError": False})
        return _result(block.id, result)

    params = inp.get("params") if isinstance(inp.get("params"), dict) else {}
    prefer = inp.get("binding")
    if needs_approval(action, prefer):
        deps.emit({"type": "approval_required", "id": block.id, "actionId": action["id"], "name": action["name"], "params": params})
        if not deps.approve(action, params, prefer):
            return err("The user declined this action. Do not retry it; ask what they want instead.")

    r = deps.exec(action, params, prefer)
    if r.error and r.error["code"] in NOT_A_REPLAY:
        result = {"ok": False, "status": r.status, "binding": r.binding, "error": r.error}
        deps.emit({"type": "tool_result", "id": block.id, "result": result, "isError": True})
        return _result(block.id, result, True)
    run = new_run(action, params, r, chat_id=chat.id, mode=deps.mode, known=expand_secrets(deps.secrets()))
    chat.runs.append(run)
    deps.evidence.save(run)
    raw = r.raw_body if r.raw_body is not None else r.body
    if r.ok and action["verb"] != "read":
        chat.writes.append({"runId": run["runId"], "actionId": action["id"], "verb": action["verb"], "resource": action["resource"], "params": params, "responseBody": raw})
    # A read can verify earlier writes; a 404 lookup counts only as evidence that something was deleted.
    if action["verb"] == "read" and (r.ok or r.status == 404):
        read = {"body": raw, "resource": action["resource"], "params": params, "status": r.status}
        for w in chat.writes:
            if not r.ok and w["verb"] != "delete":
                continue
            wr = next(x for x in chat.runs if x["runId"] == w["runId"])
            if wr.get("verifiedBy") or not is_verified_by(w, read):
                continue
            wr["verifiedBy"] = {"runId": run["runId"], "actionId": action["id"]}
            deps.evidence.save(wr)
            deps.emit({"type": "verified", "writeRunId": wr["runId"], "readRunId": run["runId"], "writeActionId": w["actionId"], "readActionId": action["id"]})

    result = {"runId": run["runId"], "ok": r.ok, "status": r.status, "binding": r.binding, **({"error": r.error} if r.error else {}), "body": r.body, **({"truncated": True} if r.truncated else {})}
    deps.emit({"type": "tool_result", "id": block.id, "result": result, "isError": not r.ok, "runId": run["runId"]})
    return _result(block.id, result, not r.ok)


def run_turn(chat: Chat, text: str, deps: AgentDeps) -> None:
    """One user turn: loops model <-> tools until the model ends its turn."""
    chat.messages.append({"role": "user", "content": text})
    system = system_prompt(chat.product, deps.catalog.counts())
    try:
        for _ in range(MAX_ITERATIONS):
            res = deps.client.beta.messages.create(
                model=model(), max_tokens=16000, system=system, tools=TOOLS, messages=chat.messages,
                betas=["server-side-fallback-2026-07-01"], fallbacks="default",
                output_config={"effort": "medium"}, cache_control={"type": "ephemeral"},
            )
            if res.stop_reason == "refusal":
                deps.emit({"type": "error", "message": "The model declined this request."})
                return
            # Content goes back unchanged (thinking and fallback blocks included).
            chat.messages.append({"role": "assistant", "content": res.content})
            for b in res.content:
                if b.type == "text" and b.text.strip():
                    deps.emit({"type": "text", "text": b.text})
            if res.stop_reason == "pause_turn":
                continue
            uses = [b for b in res.content if b.type == "tool_use"]
            if res.stop_reason != "tool_use" or not uses:
                # A truncated reply can end on a tool_use; answer it so the history stays valid for the next turn.
                if uses:
                    chat.messages.append({"role": "user", "content": [
                        {"type": "tool_result", "tool_use_id": u.id, "content": "Not run: the reply was cut off before this call was complete.", "is_error": True} for u in uses]})
                if res.stop_reason == "max_tokens":
                    deps.emit({"type": "error", "message": "The reply hit the token limit."})
                deps.emit({"type": "done"})
                return
            results = []
            for u in uses:
                deps.emit({"type": "tool_call", "id": u.id, "name": u.name, "input": u.input})
                try:
                    results.append(_run_tool(chat, u, deps))
                except Exception as e:  # noqa: BLE001 - a failing tool must still answer its tool_use
                    message = f"Tool failed: {e}"
                    deps.emit({"type": "tool_result", "id": u.id, "result": {"error": message}, "isError": True})
                    results.append({"type": "tool_result", "tool_use_id": u.id, "content": json.dumps({"error": message}), "is_error": True})
            chat.messages.append({"role": "user", "content": results})
        deps.emit({"type": "error", "message": f"Stopped after {MAX_ITERATIONS} steps."})
    except Exception as e:  # noqa: BLE001 - API errors end the turn with a message, like the TS loop
        deps.emit({"type": "error", "message": str(e)})
