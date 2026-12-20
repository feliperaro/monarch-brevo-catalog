import { useEffect, useMemo, useRef, useState } from "react";
import { paginate, type Page } from "../pagination";
import { plainBlocks } from "../text";
import { doneLine } from "../discoveryText";
import { api, jobEvents, type Catalog, type Capture, type DiscoveryEvent, type ReplayRun, type Status } from "../api";

type Action = Catalog["actions"][number];
const PHASES = ["public", "javascript", "crawl", "record", "explore", "normalize", "label", "save"] as const;
/** Phases shown only when the job ran them. */
const OPTIONAL_PHASES = new Set(["javascript", "crawl", "record", "explore", "normalize", "label"]);

/** While a run goes on, its latest step in one line; nothing once it ends. */
export function currentStep(events: DiscoveryEvent[]): string | null {
  if (events.some((e) => e.type === "done" || e.type === "error")) return null;
  const p = [...events].reverse().find((e) => e.type === "progress") as Extract<DiscoveryEvent, { type: "progress" }> | undefined;
  return p?.message ?? null;
}

const isWarning = (e: DiscoveryEvent) => (e.type === "log" && e.level === "warn") || (e.type === "progress" && /^(blocked|refused):/.test(e.message));
const LogLine = ({ e }: { e: DiscoveryEvent }) =>
  e.type === "action" ? <>➕ <b>{e.name}</b> <Badge v={e.visibility} /></> : e.type === "progress" ? <><span className="muted">[{e.phase}]</span> {e.message}</> : e.type === "log" ? <>{e.message}</> : null;

/** The step-by-step log, closed by default: the phases, the bar and the current step already say where the run is. Warnings stay on screen above it. */
export function LogDetails({ entries, stored }: { entries: DiscoveryEvent[]; stored: { kind?: string; startedAt?: string; finished?: boolean } | null }) {
  const warnings = entries.filter(isWarning);
  const count = warnings.length ? ` (${warnings.length} warning${warnings.length === 1 ? "" : "s"})` : "";
  return (
    <>
      {warnings.length > 0 && <ul className="log">{warnings.map((e, i) => <li key={i} className="warn"><LogLine e={e} /></li>)}</ul>}
      <details><summary>{stored ? <>Log of the last {stored.kind ?? "run"}{stored.startedAt ? ` (${new Date(stored.startedAt).toLocaleString()})` : ""}{stored.finished ? "" : ": did not finish (the server restarted)"}{count}</> : `Show log${count}`}</summary>
        <ul className="log">{entries.map((e, i) => <li key={i} className={isWarning(e) ? "warn" : ""}><LogLine e={e} /></li>)}</ul>
      </details>
    </>
  );
}

/** What the page does on each job event: new actions reload the table; the end stops following, reloads once and refreshes the steps (step 2's mark). */
export function afterJobEvent(e: DiscoveryEvent, h: { load: () => unknown; stop: () => unknown; refresh: () => unknown }): void {
  if (e.type === "action") h.load();
  if (e.type === "done" || e.type === "error") { h.stop(); h.load(); h.refresh(); }
}

export function CatalogPage({ product, productUrl, status, active = true, refresh = () => {} }: { product: string; productUrl: string; status: Status | null; active?: boolean; refresh?: () => unknown }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [events, setEvents] = useState<DiscoveryEvent[]>([]);
  const [jobId, setJobId] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [vis, setVis] = useState<"all" | "public" | "private" | "both">("all");
  const [rep, setRep] = useState<"all" | "verified" | "untested" | "failed">("all");
  const [selected, setSelected] = useState<Action | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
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
      afterJobEvent(e, { load, stop: () => setJobId(null), refresh });
    });
  };
  const run = async (mode: "full" | "publicOnly") => {
    setErr("");
    try { follow((await api.startDiscovery(product, productUrl, mode, 40)).jobId); } catch (e) { setErr((e as Error).message); }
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
        <button disabled={!!jobId} onClick={() => run("publicOnly")}>Refresh public API</button>
        {jobId && <button onClick={() => api.cancelDiscovery(jobId)}>Cancel</button>}
      </div>
      {err && <p className="error">{err}</p>}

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
          {currentStep(events) && <p className="muted small">{currentStep(events)}</p>}
          {done && <p className="ok-text">{doneLine(done.counts)}</p>}
          {failed && <p className="error">Stopped: {failed.message}</p>}
          <LogDetails entries={log} stored={stored} />
        </div>
      )}

      <div className="row wrap filters">
        <span className="muted">{catalog?.actions.length ?? 0} actions: {counts.public} public · {counts.private} private · {counts.both} both · {counts.verified} verified by a fresh agent</span>
        <input className="grow" placeholder="search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="filter">Visibility <select value={vis} onChange={(e) => setVis(e.target.value as any)}>{["all", "public", "private", "both"].map((v) => <option key={v}>{v}</option>)}</select></label>
        <label className="filter">Tested <select value={rep} onChange={(e) => setRep(e.target.value as any)}>{["all", "verified", "untested", "failed"].map((v) => <option key={v} value={v}>{v === "all" ? "all" : testedLabel(v)}</option>)}</select></label>
      </div>
      <div className="split">
        <table className="actions">
          <thead><tr><th>Action</th><th>Visibility</th><th>Tested</th></tr></thead>
          <tbody>{pg.rows.map((a) => <ActionRow key={a.id} a={a} selected={selected?.id === a.id} onSelect={() => setSelected(a)} />)}</tbody>
          <tfoot><tr><td colSpan={3}><Pager pg={pg} setPage={setPage} pageSize={pageSize} setPageSize={setPageSize} /></td></tr></tfoot>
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
      <p className="mono small">{a.id} · <Badge v={a.visibility} /> · {a.verb}{a.discoveredBy ? ` · ${FOUND_BY[a.discoveredBy] ?? `found by ${a.discoveredBy}`}` : ""}</p>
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
      <h4>Agent runs ({a.replay.runs.length})</h4>
      {a.replay.runs.length === 0 ? <p className="muted">Not run by an agent yet.</p> : (
        <ul className="runs">{a.replay.runs.map((r) => (
          <li key={r.runId}><button className="small" onClick={async () => setShown({ title: `Run ${r.runId}`, data: await api.replay(product, r.runId) })}>{r.at.slice(0, 19).replace("T", " ")}</button>{" "}{r.binding ? <span className="muted">{r.binding} · </span> : null}
            {r.ok ? "ok" : "failed"}{r.verified ? " · verified ✓" : ""}{r.freshAgent ? " · fresh agent" : ""}</li>))}</ul>
      )}
      {shown && <><h4>{shown.title}</h4>{"verifiedBy" in shown.data && shown.data.verifiedBy && (
        <p className="small">verified by {shown.data.verifiedBy.actionId}{shown.data.evidence ? `: ${shown.data.evidence}` : ""}</p>)}<pre>{JSON.stringify(shown.data, null, 2)}</pre></>}
    </aside>
  );
}

/** Whether a fresh agent ran the action and a later read confirmed it. */
export function testedLabel(status: string): string {
  return status === "verified" ? "✓ Verified" : status === "failed" ? "Failed" : "Not yet";
}

const FOUND_BY: Record<string, string> = { explorer: "found by the agent exploring the app", recording: "found in a recording", crawl: "found by the crawl" };

/** One line of the actions table: the name with resource · verb under it, the visibility, and whether it was tested. */
export function ActionRow({ a, selected, onSelect }: { a: Action; selected: boolean; onSelect: () => void }) {
  return (
    <tr onClick={onSelect} className={selected ? "sel" : ""}>
      <td><div>{a.name}</div><div className="muted small">{a.resource} · {a.verb}</div></td>
      <td><Badge v={a.visibility} /></td>
      <td><RepStatus a={a} /></td>
    </tr>
  );
}

/** Tested; for "both" actions, one chip per binding so a public-only run isn't read as a private one. */
export function RepStatus({ a }: { a: any }) {
  const by = a.replay.byBinding ?? {};
  if (a.visibility !== "both") return <span className={`rep ${a.replay.status}`}>{testedLabel(a.replay.status)}</span>;
  return <>{(["public", "private"] as const).map((k) => <span key={k} className={`rep ${by[k] ?? "untested"}`} title={`${k} binding`}>{k === "public" ? "Public" : "Private"}: {testedLabel(by[k] ?? "untested")}</span>)}</>;
}
