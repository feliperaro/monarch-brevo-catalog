import { useEffect, useState } from "react";
import { api, type Dashboard as DashboardData, type ReplayRun, type Role } from "../api";
import { activityRow, catalogTotal } from "../dashboard";
import { sessionState } from "../sessionState";

export function Dashboard({ role, product, active = true }: { role: Role; product: string; active?: boolean }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [err, setErr] = useState("");
  const [shown, setShown] = useState<{ title: string; data: ReplayRun } | null>(null);
  const isAdmin = role === "admin";

  // Reload whenever the tab becomes active.
  useEffect(() => {
    if (!active) return;
    api.dashboard().then((d) => { setData(d); setErr(""); }).catch((e) => setErr(String(e.message ?? e)));
  }, [active]);

  if (!data) return <section><h2>Dashboard</h2>{err ? <p className="error">{err}</p> : <p className="muted">Loading…</p>}</section>;
  const { status, catalog, activity, users } = data;
  const rows = activity.recent.map((e) => ({ e, r: activityRow(e) }));
  const open = async (runId: string) => {
    try { setShown({ title: `Replay ${runId}`, data: await api.replay(product, runId) }); setErr(""); } catch (e) { setErr(String((e as Error).message)); }
  };

  return (
    <section>
      <h2>Dashboard</h2>
      {err && <p className="error">{err}</p>}
      <div className="cards">
        {isAdmin && (
          <div className="card">
            <h3>Connection</h3>
            {status ? (
              <div className="pills">
                <span className={status.apiKey ? "pill ok" : "pill"}>API key</span>
                <span className={sessionState(status.session).pill} title={sessionState(status.session).label}>Web session</span>
                <span className={status.anthropic ? "pill ok" : "pill warn"}>Claude</span>
              </div>
            ) : <p className="muted">No product connected yet.</p>}
          </div>
        )}
        <div className="card">
          <h3>Catalog</h3>
          {catalog ? <p>{catalogTotal(catalog)} actions: {catalog.public} public, {catalog.private} private, {catalog.both} both</p> : <p className="muted">No catalog yet.</p>}
        </div>
        <div className="card">
          <h3>{isAdmin ? "Activity" : "Your activity"}</h3>
          <p>{activity.total} total · {activity.verified} verified · {activity.failed} failed{activity.blocked ? ` · ${activity.blocked} blocked` : ""}</p>
        </div>
        {users && (
          <div className="card">
            <h3>Users</h3>
            <p>{users.total} total · {users.agents} agents · {users.pendingInvites} pending invites</p>
          </div>
        )}
      </div>
      <h3>Recent actions</h3>
      {rows.length === 0 ? <p className="muted">No actions yet. Ask the agent in Chat.</p> : (
        <table className="actions users">
          <thead><tr><th>Time</th>{isAdmin && <th>User</th>}<th>Action</th><th>Binding</th><th>Result</th><th>Run</th></tr></thead>
          <tbody>{rows.map(({ e, r }, i) => (
            <tr key={i}>
              <td className="mono small">{r.time}</td>{isAdmin && <td>{r.user}</td>}<td>{r.action}</td><td>{r.binding}</td>
              <td className={e.blocked ? "muted" : e.ok ? "ok-text" : "error"}>{r.outcome}</td>
              <td>{r.runId ? <button className="small" onClick={() => open(r.runId!)}>{r.runId.slice(-6)}</button> : <span className="muted">-</span>}</td>
            </tr>))}</tbody>
        </table>
      )}
      {shown && <div className="card"><div className="row"><h4 className="grow">{shown.title}</h4><button className="small" onClick={() => setShown(null)}>×</button></div><pre>{JSON.stringify(shown.data, null, 2)}</pre></div>}
    </section>
  );
}
