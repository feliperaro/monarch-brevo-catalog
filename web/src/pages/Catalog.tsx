import { useEffect, useMemo, useRef, useState } from "react";
import { paginate, type Page } from "../pagination";
import { plainBlocks } from "../text";
import { Viewer } from "../Viewer";
import { api, jobEvents, type Catalog, type Capture, type DiscoveryEvent, type ReplayRun, type Status } from "../api";

type Action = Catalog["actions"][number];
const PHASES = ["public", "crawl", "record", "explore", "normalize", "label", "save"] as const;
/** Phases shown only when the job ran them. */
const OPTIONAL_PHASES = new Set(["record", "explore"]);

export function CatalogPage({ product, productUrl, status, active = true }: { product: string; productUrl: string; status: Status | null; active?: boolean }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [events, setEvents] = useState<DiscoveryEvent[]>([]);
  const [jobId, setJobId] = useState<string | null>(null);
  const [recording, setRecording] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [vis, setVis] = useState<"all" | "public" | "private" | "both">("all");
  const [rep, setRep] = useState<"all" | "verified" | "untested" | "failed">("all");
  const [selected, setSelected] = useState<Action | null>(null);
  const [maxPages, setMaxPages] = useState(40);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [consent, setConsent] = useState<false | "asking">(false);
  const [maxSteps, setMaxSteps] = useState(120);
  const stopRef = useRef<() => void>(() => {});
  /** Set when the log shown is the stored one of an earlier run, not a live job. */
  const [stored, setStored] = useState<{ kind?: string; startedAt?: string; finished?: boolean } | null>(null);

  const load = async () => setCatalog(await api.catalog(product));
  useEffect(() => { load(); return () => stopRef.current(); }, [product]);
  // After a reload, show the last run's log (kept on the server) instead of nothing.
  useEffect(() => {
    api.lastDiscovery(product).then((l) => {
      if (l.events.length) { setEvents((xs) => xs.length ? xs : l.events); setStored({ kind: l.kind, startedAt: l.startedAt, finished: l.finished }); }
    }).catch(() => undefined);
  }, [product]);
  // Coming back to this tab (e.g. after a chat replayed actions): show fresh replay status.
  useEffect(() => { if (active) load().catch(() => undefined); }, [active]);

  const follow = (id: string) => {
    setEvents([]); setStored(null); setJobId(id);
    stopRef.current = jobEvents(id, (e) => {
      setEvents((xs) => [...xs, e]);
      if (e.type === "action" || e.type === "done") load();
      if (e.type === "done" || e.type === "error") { setJobId(null); setRecording(null); load(); }
    });
  };
  const run = async (mode: "full" | "publicOnly") => {
    setErr("");
    try { follow((await api.startDiscovery(product, productUrl, mode, maxPages)).jobId); } catch (e) { setErr((e as Error).message); }
  };
  const explore = async () => {
    setErr(""); setConsent(false);
    try { follow((await api.explore(product, maxSteps)).jobId); } catch (e) { setErr((e as Error).message); }
  };
  const record = async () => {
    setErr("");
    try { const { jobId } = await api.recordStart(product); setRecording(jobId); follow(jobId); } catch (e) { setErr((e as Error).message); }
  };

  const phase = [...events].reverse().find((e) => e.type === "phase") as Extract<DiscoveryEvent, { type: "phase" }> | undefined;
  const progress = [...events].reverse().find((e) => e.type === "progress") as Extract<DiscoveryEvent, { type: "progress" }> | undefined;
  const done = events.find((e) => e.type === "done") as Extract<DiscoveryEvent, { type: "done" }> | undefined;
  const failed = events.find((e) => e.type === "error") as Extract<DiscoveryEvent, { type: "error" }> | undefined;
  const log = events.filter((e) => e.type === "progress" || e.type === "log" || e.type === "action").slice(jobId ? -60 : -400).reverse();

  const actions = useMemo(() => {
    const needle = q.toLowerCase();
    return (catalog?.actions ?? []).filter((a) =>
      (vis === "all" || a.visibility === vis) && (rep === "all" || a.replay.status === rep) &&
      (!needle || `${a.id} ${a.name} ${a.description} ${a.resource}`.toLowerCase().includes(needle)));
  }, [catalog, q, vis, rep]);
  // A new search or filter starts again at page 1.
  useEffect(() => setPage(1), [q, vis, rep, pageSize]);
  const pg = paginate(actions, page, pageSize);
  const counts = useMemo(() => {
    const c = { public: 0, private: 0, both: 0, verified: 0 };
    for (const a of catalog?.actions ?? []) { c[a.visibility]++; if (a.replay.status === "verified") c.verified++; }
    return c;
  }, [catalog]);

  return (
    <section>
      <h2>Explore the catalog</h2>
      <div className="row wrap">
        <button className="primary" disabled={!!jobId} onClick={() => run("full")}>Run discovery</button>
        <label className="muted">crawl up to <input type="number" min={1} max={300} value={maxPages} onChange={(e) => setMaxPages(Number(e.target.value))} style={{ width: 64 }} /> pages</label>
        <button disabled={!!jobId} onClick={() => run("publicOnly")}>Public API only</button>
        {!recording ? <button disabled={!!jobId || !status?.session.connected} onClick={record} title="Opens a signed-in browser; everything you do there is captured">● Record a flow</button>
          : <button className="danger" onClick={() => api.recordStop(recording)}>■ Stop recording &amp; analyse</button>}
        <button disabled={!!jobId || !status?.session.connected || !status?.anthropic} onClick={() => setConsent("asking")} title="Claude drives a signed-in browser to find private actions">✦ Let Claude explore</button>
        {jobId && !recording && <button onClick={() => api.cancelDiscovery(jobId)}>Cancel</button>}
      </div>
      {consent === "asking" && (
        <div className="note consent">
          <p><b>Claude will act in your signed-in Brevo account.</b> These rules are enforced in code, not left to the model:</p>
          <ul>
            <li>It types only values starting with <code>mc-test-</code> (search boxes excepted).</li>
            <li>It changes or deletes only objects it created in this run; any other change or delete is blocked before it leaves the browser.</li>
            <li>It sends nothing, except one test email of a campaign it created, to <code>TEST_EMAIL</code> from your .env alone, if set.</li>
            <li>It never opens sign-out, billing or other domains. Blocked requests are listed in the log.</li>
          </ul>
          <div className="row wrap">
            <label className="muted">up to <input type="number" min={5} max={300} value={maxSteps} onChange={(e) => setMaxSteps(Number(e.target.value))} style={{ width: 64 }} /> steps (stops at {(maxSteps * 12.5).toFixed(0)}k tokens)</label>
            <button className="primary" onClick={explore}>I agree, start exploring</button>
            <button onClick={() => setConsent(false)}>Cancel</button>
          </div>
        </div>
      )}
      {!status?.session.connected && <p className="note">Private discovery needs the web session: connect it on the Connect page first.</p>}
      {recording && <p className="note">Recording: use the browser window that opened to do real tasks (create a list, a segment, duplicate a campaign, change a setting). Click Stop when you are done. Each distinct request becomes a candidate action.</p>}
      {err && <p className="error">{err}</p>}
      {jobId && (recording || events.some((e) => e.type === "phase" && e.phase === "explore")) && !events.some((e) => e.type === "phase" && e.phase === "normalize") && (
        <Viewer url={status?.viewerUrl} label={recording ? "Recording browser: do your tasks here" : "The browser Claude is driving"} />
      )}

      {events.length > 0 && (
        <div className="progress">
          <div className="phases">
            {PHASES.filter((p) => !OPTIONAL_PHASES.has(p) || events.some((e) => e.type === "phase" && e.phase === p)).map((p) => {
              const seen = events.some((e) => e.type === "phase" && e.phase === p);
              return <span key={p} className={phase?.phase === p && !done && !failed ? "phase current" : seen ? "phase seen" : "phase"}>{p}</span>;
            })}
          </div>
          {progress && !done && (
            <div className="bar"><div style={{ width: progress.total ? `${Math.min(100, (100 * progress.done) / progress.total)}%` : "100%" }} className={progress.total ? "" : "indeterminate"} /></div>
          )}
          {done && <p className="ok-text">Done: {done.counts.public} public · {done.counts.private} private · {done.counts.both} both · {done.counts.captures} requests captured</p>}
          {failed && <p className="error">Stopped: {failed.message}</p>}
          <details open={!!jobId}><summary>{stored ? <>Log of the last {stored.kind ?? "run"}{stored.startedAt ? ` (${new Date(stored.startedAt).toLocaleString()})` : ""}{stored.finished ? "" : ": did not finish (the server restarted)"}</> : "Live log"}</summary>
            <ul className="log">{log.map((e, i) => <li key={i} className={(e.type === "log" && e.level === "warn") || (e.type === "progress" && /^(blocked|refused):/.test(e.message)) ? "warn" : ""}>
              {e.type === "action" ? <>➕ <b>{e.name}</b> <Badge v={e.visibility} /></> : e.type === "progress" ? <><span className="muted">[{e.phase}]</span> {e.message}</> : e.type === "log" ? e.message : null}
            </li>)}</ul>
          </details>
        </div>
      )}

      <div className="row wrap filters">
        <span className="muted">{catalog?.actions.length ?? 0} actions: {counts.public} public · {counts.private} private · {counts.both} both · {counts.verified} verified by a fresh agent</span>
        <input className="grow" placeholder="search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={vis} onChange={(e) => setVis(e.target.value as any)}>{["all", "public", "private", "both"].map((v) => <option key={v}>{v}</option>)}</select>
        <select value={rep} onChange={(e) => setRep(e.target.value as any)}>{["all", "verified", "untested", "failed"].map((v) => <option key={v}>{v}</option>)}</select>
      </div>
      <div className="split">
        <table className="actions">
          <thead><tr><th>Action</th><th>Resource</th><th>Verb</th><th>Visibility</th><th>Replay</th></tr></thead>
          <tbody>{pg.rows.map((a) => (
            <tr key={a.id} onClick={() => setSelected(a)} className={selected?.id === a.id ? "sel" : ""}>
              <td><div>{a.name}</div><div className="muted mono small">{a.id}</div></td><td>{a.resource}</td><td>{a.verb}</td>
              <td><Badge v={a.visibility} />{a.discoveredBy && a.discoveredBy !== "crawl" ? <span className="badge found-by" title="who found the private request">{a.discoveredBy}</span> : null}</td><td><RepStatus a={a} /></td>
            </tr>))}</tbody>
          <tfoot><tr><td colSpan={5}><Pager pg={pg} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} /></td></tr></tfoot>
        </table>
        {selected && <Detail product={product} a={selected} onClose={() => setSelected(null)} />}
      </div>
    </section>
  );
}

/** Page controls under the actions table. */
function Pager({ pg, setPage, pageSize, setPageSize }: { pg: Page<Action>; setPage: (p: number) => void; pageSize: number; setPageSize: (n: number) => void }) {
  return (
    <div className="row wrap pager">
      <span className="muted">{pg.total ? `${pg.from}–${pg.to} of ${pg.total}` : "no actions match"}</span>
      <span className="grow" />
      <button disabled={pg.page <= 1} onClick={() => setPage(1)} title="first page">«</button>
      <button disabled={pg.page <= 1} onClick={() => setPage(pg.page - 1)} title="previous page">‹ Prev</button>
      <span>page {pg.page} of {pg.pages}</span>
      <button disabled={pg.page >= pg.pages} onClick={() => setPage(pg.page + 1)} title="next page">Next ›</button>
      <button disabled={pg.page >= pg.pages} onClick={() => setPage(pg.pages)} title="last page">»</button>
      <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} title="rows per page">{[10, 25, 50].map((n) => <option key={n} value={n}>{n} / page</option>)}</select>
    </div>
  );
}

/** A spec description as plain paragraphs and lists (no raw markdown). */
function Description({ text }: { text: string }) {
  const groups: { kind: "p" | "li"; texts: string[] }[] = [];
  for (const b of plainBlocks(text)) {
    const last = groups[groups.length - 1];
    if (b.kind === "li" && last?.kind === "li") last.texts.push(b.text);
    else groups.push({ kind: b.kind, texts: [b.text] });
  }
  return <div className="desc">{groups.map((g, i) => g.kind === "p" ? <p key={i}>{g.texts[0]}</p> : <ul key={i}>{g.texts.map((t, j) => <li key={j}>{t}</li>)}</ul>)}</div>;
}

export const Badge = ({ v }: { v: string }) => <span className={`badge ${v}`}>{v}</span>;

function Detail({ product, a, onClose }: { product: string; a: Action; onClose: () => void }) {
  const [shown, setShown] = useState<{ title: string; data: Capture | ReplayRun } | null>(null);
  useEffect(() => { setShown(null); }, [a.id]);
  return (
    <aside className="detail">
      <div className="row"><h3 className="grow">{a.name}</h3><button onClick={onClose}>×</button></div>
      <p className="mono small">{a.id} · <Badge v={a.visibility} /> · {a.verb}{a.discoveredBy ? ` · found by ${a.discoveredBy}` : ""}</p>
      <Description text={a.description} />
      {a.bindings.map((b) => (
        <div key={b.kind} className="binding">
          <h4>{b.kind === "public" ? "Public API" : "Private web-app request"}</h4>
          <p className="mono small">{b.method} {b.baseUrl}{b.pathTemplate}</p>
          <p className="muted small">auth: {b.auth.type === "apiKey" ? `API key header ${b.auth.header}` : `signed-in session (${b.auth.headers.length} header recipes)`} ·{" "}
            {b.source.type === "openapi" ? `docs: operation ${b.source.operationId}` : b.source.type === "postman" ? `Postman collection "${b.source.collection}" · ${b.source.folder}` : `captured ${b.source.captureIds.length}×`}</p>
          {b.source.type === "capture" && <div className="row wrap">{b.source.captureIds.map((id) => <button key={id} className="small" onClick={async () => setShown({ title: `Capture ${id}`, data: await api.capture(product, id) })}>capture {id.slice(-6)}</button>)}</div>}
          <details><summary>input schema</summary><pre>{JSON.stringify(b.inputSchema, null, 2)}</pre></details>
        </div>
      ))}
      <h4>Replays ({a.replay.runs.length})</h4>
      {a.replay.runs.length === 0 ? <p className="muted">Not run by an agent yet.</p> : (
        <ul className="runs">{a.replay.runs.map((r) => (
          <li key={r.runId}><button className="small" onClick={async () => setShown({ title: `Replay ${r.runId}`, data: await api.replay(product, r.runId) })}>{r.at.slice(0, 19).replace("T", " ")}</button>{" "}{r.binding ? <span className="muted">{r.binding} · </span> : null}
            {r.ok ? "ok" : "failed"}{r.verified ? " · verified ✓" : ""}{r.freshAgent ? " · fresh agent" : ""}</li>))}</ul>
      )}
      {shown && <><h4>{shown.title}</h4>{"verifiedBy" in shown.data && shown.data.verifiedBy && (
        <p className="small">verified by {shown.data.verifiedBy.actionId}{shown.data.evidence ? `: ${shown.data.evidence}` : ""}</p>)}<pre>{JSON.stringify(shown.data, null, 2)}</pre></>}
    </aside>
  );
}

/** Overall replay status; for "both" actions, one chip per binding so a public-only replay isn't read as a private one. */
function RepStatus({ a }: { a: any }) {
  const by = a.replay.byBinding ?? {};
  if (a.visibility !== "both") return <span className={`rep ${a.replay.status}`}>{a.replay.status}</span>;
  return <>{(["public", "private"] as const).map((k) => <span key={k} className={`rep ${by[k] ?? "untested"}`} title={`${k} binding`}>{k[0].toUpperCase()}: {by[k] ?? "untested"}</span>)}</>;
}
