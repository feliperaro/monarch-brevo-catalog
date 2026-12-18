"""A fake Anthropic client that returns scripted replies and records every request."""
import copy
from types import SimpleNamespace


def text(t):
    return SimpleNamespace(type="text", text=t)


def tool(id, name, input):
    return SimpleNamespace(type="tool_use", id=id, name=name, input=input)


def reply(stop_reason, *blocks):
    return SimpleNamespace(stop_reason=stop_reason, content=list(blocks))


class FakeClient:
    def __init__(self, replies):
        self.replies = list(replies)
        self.requests = []
        self.beta = SimpleNamespace(messages=SimpleNamespace(create=self._create))

    def _create(self, **kw):
        self.requests.append({**kw, "messages": copy.deepcopy(kw["messages"])})
        if not self.replies:
            raise AssertionError("no scripted reply left")
        return self.replies.pop(0)


def _get(b, k):
    return b.get(k) if isinstance(b, dict) else getattr(b, k, None)


def history_is_valid(messages):
    """Every tool_use in an assistant turn is answered by a tool_result in the next user turn."""
    for i, m in enumerate(messages):
        if m["role"] != "assistant" or isinstance(m["content"], str):
            continue
        uses = [_get(b, "id") for b in m["content"] if _get(b, "type") == "tool_use"]
        if not uses:
            continue
        if i + 1 >= len(messages):
            return False
        nxt = messages[i + 1]["content"]
        answered = {_get(b, "tool_use_id") for b in nxt if _get(b, "type") == "tool_result"} if isinstance(nxt, list) else set()
        if set(uses) - answered:
            return False
    return True
