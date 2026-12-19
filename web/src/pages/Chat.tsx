import { useEffect, useRef, useState } from "react";
import { api, sendChat, type AgentEvent, type Status } from "../api";

type Item =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | { kind: "tool"; id: string; name: string; input: unknown; result?: unknown; isError?: boolean; runId?: string }
  | { kind: "approval"; id: string; actionId: string; name: string; params: unknown; answered?: boolean }
  | { kind: "verified"; writeActionId: string; readActionId: string; writeRunId: string }
  | { kind: "error"; text: string };

const SAMPLES = [
  "Create a contact for Eduardo (eduardo@example.com) and add him to the Newsletter list.",
  "Which private actions can you do that the public API can't? Pick one that is safe and run it.",
  "List my contact lists with their subscriber counts.",
  "Create a draft email campaign called 'mc-test spring sale' to the Newsletter list.",
];

export function Chat({ product, status, onTurnEnd }: { product: string; status: Status | null; onTurnEnd?: () => void }) {
  const [chatId, setChatId] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  const fresh = async () => { setItems([]); setChatId((await api.newChat(product)).chatId); };
  useEffect(() => { fresh(); }, [product]);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [items]);

  const onEvent = (e: AgentEvent) => setItems((xs) => {
    switch (e.type) {
      case "text": return [...xs, { kind: "assistant", text: e.text }];
      case "tool_call": return [...xs, { kind: "tool", id: e.id, name: e.name, input: e.input }];
      case "tool_result": return xs.map((x) => (x.kind === "tool" && x.id === e.id ? { ...x, result: e.result, isError: e.isError, runId: e.runId } : x));
      case "approval_required": return [...xs, { kind: "approval", id: e.id, actionId: e.actionId, name: e.name, params: e.params }];
      case "verified": return [...xs, { kind: "verified", writeActionId: e.writeActionId, readActionId: e.readActionId, writeRunId: e.writeRunId }];
      case "error": return [...xs, { kind: "error", text: e.message }];
      default: return xs;
    }
  });

  const send = async (t = text) => {
    if (busy || !chatId || !t.trim()) return; // Enter while a turn runs must not start a second one
    setText(""); setBusy(true);
    setItems((xs) => [...xs, { kind: "user", text: t }]);
    try { await sendChat(chatId, t, onEvent); } finally { setBusy(false); onTurnEnd?.(); }
  };
  const answer = async (id: string, ok: boolean) => {
    if (!chatId) return;
    setItems((xs) => xs.map((x) => (x.kind === "approval" && x.id === id ? { ...x, answered: true } : x)));
    await api.approve(chatId, id, ok);
  };

  return (
    <section className="chat">
      <div className="row">
        <h2 className="grow">Run actions through chat</h2>
        <button onClick={fresh} disabled={busy} title="A new agent that knows nothing but the catalog">New chat (fresh agent)</button>
      </div>
      <p className="muted small">Each chat is a fresh agent: it sees only the catalog tools (search, describe, execute). Every call it makes is saved as replay evidence. Deletes and sends ask for your approval first.</p>
      {!status?.anthropic && <p className="error">Claude is not configured on the server: set ANTHROPIC_API_KEY in .env (or run `ant auth login`) and restart.</p>}
      <div className="transcript">
        {items.length === 0 && <div className="samples">{SAMPLES.map((s) => <button key={s} className="sample" onClick={() => send(s)} disabled={busy}>{s}</button>)}</div>}
        {items.map((it, i) => {
          if (it.kind === "user") return <div key={i} className="msg user">{it.text}</div>;
          if (it.kind === "assistant") return <div key={i} className="msg assistant">{it.text}</div>;
          if (it.kind === "error") return <div key={i} className="msg error">{it.text}</div>;
          if (it.kind === "verified") return <div key={i} className="chip">✓ verified: <b>{it.writeActionId}</b> confirmed by a read of <b>{it.readActionId}</b></div>;
          if (it.kind === "approval") return (
            <div key={i} className="approval">Approve <b>{it.name}</b> ({it.actionId})?<pre>{JSON.stringify(it.params, null, 2)}</pre>
              {!it.answered && <div className="row"><button className="danger" onClick={() => answer(it.id, true)}>Approve</button><button onClick={() => answer(it.id, false)}>Decline</button></div>}</div>);
          const res = it.result as any;
          const label = it.name === "execute_action" ? `${(it.input as any)?.action_id}${(it.input as any)?.binding ? ` [${(it.input as any).binding}]` : ""}` : it.name === "search_catalog" ? `"${(it.input as any)?.query}"` : (it.input as any)?.action_id;
          return (
            <details key={i} className={`tool ${it.result === undefined ? "pending" : it.isError ? "err" : "ok"}`}>
              <summary><span className="mono">{it.name}</span> {label} {res?.binding && <span className={`badge ${res.binding}`}>{res.binding}</span>} {res?.status ? <span className="muted">HTTP {res.status}</span> : null} {res?.error ? <span className="error">{res.error.code ?? res.error}</span> : null}</summary>
              <pre>{JSON.stringify(it.input, null, 2)}</pre>
              {it.result !== undefined && <pre>{JSON.stringify(it.result, null, 2)}</pre>}
            </details>
          );
        })}
        {busy && <div className="muted">working…</div>}
        <div ref={end} />
      </div>
      <div className="row composer">
        <textarea className="grow" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask for something in plain language…"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <button className="primary" onClick={() => send()} disabled={busy || !text.trim()}>Send</button>
      </div>
    </section>
  );
}
