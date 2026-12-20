import { useEffect, useRef, useState } from "react";
import { api, sendChat, type AgentEvent, type Status } from "../api";
import { approvalNote, chatReducer, type Item } from "../chatItems";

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
  // The server says no model is set: nothing can be sent. App's banner says why, so this page adds no second warning.
  const noModel = status?.anthropic === false;

  const fresh = async () => { setItems([]); setChatId((await api.newChat(product)).chatId); };
  useEffect(() => { fresh(); }, [product]);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [items]);

  const onEvent = (e: AgentEvent) => setItems((xs) => chatReducer(xs, e));

  const send = async (t = text) => {
    if (busy || noModel || !chatId || !t.trim()) return; // Enter while a turn runs must not start a second one
    setText(""); setBusy(true);
    setItems((xs) => [...xs, { kind: "user", text: t }]);
    try { await sendChat(chatId, t, onEvent); } finally { setBusy(false); onTurnEnd?.(); }
  };
  const answer = async (id: string, ok: boolean) => {
    if (!chatId) return;
    const mark = (state: "approved" | "declined" | "expired") => setItems((xs) => xs.map((x) => (x.kind === "approval" && x.id === id ? { ...x, state } : x)));
    mark(ok ? "approved" : "declined");
    // A late click finds no pending approval on the server: the card expired, so say so instead of failing silently.
    try { await api.approve(chatId, id, ok); } catch { mark("expired"); }
  };

  return (
    <section className="chat">
      <div className="row">
        <h2 className="grow">Run actions through chat</h2>
        <button onClick={fresh} disabled={busy} title="A new agent that knows nothing but the catalog">New chat (fresh agent)</button>
      </div>
      <p className="muted small">Each chat is a fresh agent: it sees only the catalog tools (search, describe, execute). Every call it makes is saved as replay evidence. Deletes and sends ask for your approval first.</p>
      <div className="transcript">
        {items.length === 0 && <div className="samples">{SAMPLES.map((s) => <button key={s} className="sample" onClick={() => send(s)} disabled={busy || noModel}>{s}</button>)}</div>}
        {items.map((it, i) => {
          if (it.kind === "user") return <div key={i} className="msg user">{it.text}</div>;
          if (it.kind === "assistant") return <div key={i} className="msg assistant">{it.text}</div>;
          if (it.kind === "error") return <div key={i} className="msg error">{it.text}</div>;
          if (it.kind === "verified") return <div key={i} className="chip">✓ verified: <b>{it.writeActionId}</b> confirmed by a read of <b>{it.readActionId}</b></div>;
          if (it.kind === "approval") return (
            <div key={i} className="approval">Approve <b>{it.name}</b> ({it.actionId})?<pre>{JSON.stringify(it.params, null, 2)}</pre>
              {!it.state ? <div className="row"><button className="danger" onClick={() => answer(it.id, true)}>Approve</button><button onClick={() => answer(it.id, false)}>Decline</button></div>
                : <p className={`small ${it.state === "approved" ? "" : "muted"}`}>{approvalNote(it)}</p>}</div>);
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
        <textarea className="grow" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask for something in plain language…" disabled={noModel}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <button className="primary" onClick={() => send()} disabled={busy || noModel || !text.trim()}>Send</button>
      </div>
    </section>
  );
}
