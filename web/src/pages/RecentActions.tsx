import { useEffect, useState } from "react";
import { api, type Dashboard, type ReplayRun } from "../api";
import { activityRow } from "../dashboard";

/** Step 3's side panel: what the agent ran, through which door, and whether a read-back verified it (brief 03/04). */
export function RecentActions({ product, refreshKey }: { product: string; refreshKey: number }) {
  const [data, setData] = useState<Dashboard["activity"] | null>(null);
  const [shown, setShown] = useState<{ runId: string; run: ReplayRun } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api.dashboard().then((d) => setData(d.activity)).catch((e) => setErr(String(e.message ?? e))); }, [refreshKey]);
  const open = async (runId: string) => {
    try { setShown({ runId, run: await api.replay(product, runId) }); setErr(""); } catch (e) { setErr(String((e as Error).message)); }
  };
  const rows = (data?.recent ?? []).slice(0, 8).map((e) => ({ e, r: activityRow(e) }));
  return (
    <aside className="recent">
      <h3>Recent actions</h3>
      {data && <p className="muted small">{data.verified} verified · {data.failed} failed{data.declined ? ` · ${data.declined} declined` : ""}{data.blocked ? ` · ${data.blocked} blocked` : ""}</p>}
      {err && <p className="error">{err}</p>}
      {rows.length === 0 ? <p className="muted small">Nothing yet. Each action the agent runs shows up here with how it was verified.</p> : (
        <ul className="recent-list">{rows.map(({ e, r }, i) => (
          <li key={i}>
            <div className="row"><b className="grow">{r.action}</b>{e.binding && <span className={`tag ${e.binding}`}>{e.binding}</span>}</div>
            <div className="row small">
              <span className={`grow ${e.blocked || e.declined ? "muted" : e.ok || e.evidence ? "ok-text" : "error"}`}>{r.outcome}</span>
              {r.runId && <button className="small" onClick={() => open(r.runId!)} title="The request that ran and the read-back that verified it">evidence</button>}
            </div>
          </li>))}</ul>
      )}
      {shown && (
        <div className="card">
          <div className="row"><h4 className="grow">Run {shown.runId.slice(-6)}</h4><button className="small" onClick={() => setShown(null)}>×</button></div>
          {shown.run.verifiedBy && <p className="small">Verified by {shown.run.verifiedBy.actionId}{shown.run.evidence ? `: ${shown.run.evidence}` : ""}</p>}
          <pre>{JSON.stringify(shown.run, null, 2)}</pre>
        </div>
      )}
    </aside>
  );
}
