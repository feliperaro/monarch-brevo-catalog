import { useEffect, useState } from "react";
import { api, blockedIpOf, type AuthMethod, type Connection, type Status } from "../api";
import { connectionSummary, displayName, methodSource } from "../connections";
import { Viewer } from "../Viewer";
import { sessionState } from "../sessionState";
import { EXPIRED_SESSION_HELP, keepsLoginWindow } from "../signIn";
import { shownMethods } from "../connectMethods";

type Props = { productUrl: string; setProductUrl: (u: string) => void; product: string; setProduct: (p: string) => void; status: Status | null; refresh: () => Promise<void> };

export function Connect({ productUrl, setProductUrl, product, setProduct, status, refresh }: Props) {
  const [methods, setMethods] = useState<AuthMethod[] | null>(null);
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const loadConnections = () => api.connections().then((r) => setConnections(r.connections)).catch(() => setConnections([]));
  // After a reload, rebuild the cards from what the last Detect found instead of showing an empty page.
  useEffect(() => {
    api.workspace().then((w) => { if (w.product && w.methods) setMethods((m) => m ?? w.methods!); }).catch(() => {});
  }, []);
  // The row marks follow the same status as the cards (key saved, signed in, refused IP).
  useEffect(() => { loadConnections(); }, [status]);
  useEffect(() => {
    if (!busy) return;
    setElapsed(0);
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [busy]);

  const detect = async () => {
    setBusy(true); setErr(""); setInfo("");
    try {
      const r = await api.probe(productUrl);
      setProduct(r.product);
      setMethods(r.methods);
      setAdding(false);
      setInfo(r.publicActions ? `Found ${r.specUrls.length} OpenAPI spec(s): ${r.publicActions} public actions added to the catalog.` : "No public API spec found.");
      await loadConnections();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const select = async (c: Connection) => {
    setErr(""); setInfo("");
    try {
      await api.selectConnection(c.product);
      setProduct(c.product); setProductUrl(c.productUrl); setMethods(c.methods ?? null);
      await loadConnections();
    } catch (e) { setErr((e as Error).message); }
  };
  const shown = shownMethods(methods);
  const none = connections !== null && connections.length === 0;

  return (
    <section>
      <h2>Connect an account</h2>
      <div className="row connections-head">
        <h3 className="grow">Connections</h3>
        {!none && !adding && <button onClick={() => setAdding(true)}>+ Add a product</button>}
      </div>
      {connections && connections.length > 0 && <ConnectionList connections={connections} onSelect={select} />}
      {(none || adding) && (
        <div className="card add-product">
          <p className="muted">Enter a product's URL. The app looks for its public API spec and its login page, then shows you each way to connect your own account.</p>
          <div className="row">
            <input className="grow" value={productUrl} onChange={(e) => setProductUrl(e.target.value)} placeholder="https://www.brevo.com" onKeyDown={(e) => e.key === "Enter" && detect()} />
            <button className="primary" onClick={detect} disabled={busy}>{busy ? "Detecting…" : "Detect auth methods"}</button>
            {adding && <button onClick={() => setAdding(false)} disabled={busy}>Cancel</button>}
          </div>
          {busy && <p className="muted">Looking for API specs and the login page… {elapsed}s</p>}
        </div>
      )}
      {err && <p className="error">{err}</p>}
      {info && <p className="note">{info}</p>}
      {product && shown.length > 0 && (
        <>
          <h3 className="methods-head">{displayName(product)} · {shown.length} way{shown.length > 1 ? "s" : ""} to connect</h3>
          <div className="cards">
            {shown.map((m, i) => (
              <div key={i} className="method">
                <p className="eyebrow">{"①②③④"[i]} {m.kind === "apiKey" ? "Public actions" : "Private actions"} · {methodSource(m)}</p>
                {m.kind === "apiKey" ? <ApiKeyCard m={m} product={product} status={status} refresh={refresh} />
                  : m.kind === "webSession" ? <SessionCard m={m} product={product} status={status} refresh={refresh} /> : null}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

const MARK = { done: "✓", attention: "⚠", todo: "·" } as const;

/** One row per product Detect has seen; the current one is the product steps 2 and 3 work on. */
export function ConnectionList({ connections, onSelect }: { connections: Connection[]; onSelect: (c: Connection) => void }) {
  return (
    <ul className="connections">
      {connections.map((c) => {
        const d = connectionSummary(c.status);
        const n = c.catalog.public + c.catalog.private + c.catalog.both;
        return (
          <li key={c.product}>
            <button className={`connection ${c.current ? "current" : ""}`} aria-current={c.current ? "true" : undefined} onClick={() => !c.current && onSelect(c)}>
              <span className="conn-name">{displayName(c.product)}</span>
              <span className="muted small mono">{c.productUrl.replace(/^https?:\/\//, "")}</span>
              <span className={`door ${d.public.mark}`}><span className="tag">public</span> {MARK[d.public.mark]} {d.public.text}</span>
              <span className={`door ${d.private.mark}`}><span className="tag private">private</span> {MARK[d.private.mark]} {d.private.text}</span>
              <span className="muted small">{n} actions</span>
              <span className="conn-state small">{c.current ? "selected" : "select →"}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Brevo blocks API calls from addresses not on the account's list: name this one and let the user retry once approved. */
export function IpApprovalPanel({ ip, retryLabel, onRetry }: { ip: string; retryLabel: string; onRetry: () => void }) {
  return (
    <div className="note">
      Approve this IP in Brevo: <code>{ip}</code>
      <div className="row"><a className="button primary" href="https://app.brevo.com/security/authorised_ips" target="_blank" rel="noreferrer">Open Authorised IPs ↗</a>
        <button onClick={onRetry}>{retryLabel}</button></div>
      <p className="muted small">Brevo checks the IP of every API call. Home connections change IPv6 addresses often; you can also turn IP blocking off on that page.</p>
    </div>
  );
}

function ApiKeyCard({ m, product, status, refresh }: { m: Extract<AuthMethod, { kind: "apiKey" }>; product: string; status: Status | null; refresh: () => Promise<void> }) {
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [blocked, setBlocked] = useState<string | null>(null);
  const save = async () => {
    setErr(""); setMsg("");
    try {
      const r = await api.saveApiKey(product, key);
      setKey(""); setBlocked(null);
      setMsg(r.validatedWith ? `Saved and checked with “${r.validatedWith}”.${r.note ? " " + r.note : ""}` : r.note ?? "Saved.");
      await refresh();
    } catch (e) {
      const ip = blockedIpOf(e);
      if (ip) setBlocked(ip); else { setBlocked(null); setErr((e as Error).message); }
    }
  };
  return (
    <div className="card">
      <h3>API key <span className="tag">public actions</span></h3>
      <p className="muted">Sent as the <code>{m.header}</code> header. {m.guidance}</p>
      {product === "brevo" && <p className="muted">For Brevo: <b>Settings → SMTP &amp; API → API Keys → Generate a new API key</b>. Brevo may block calls from a new IP address: if a check fails with “unrecognised IP”, approve this IP under <b>Security → Authorised IPs</b>.</p>}
      {status?.apiKey ? (
        <>
          <div className="row">{status.apiKeyCheck?.ok === false
            ? <span className="error grow">⚠ Brevo refused the saved key{status.apiKeyCheck.ip ? " from this machine" : ""}.</span>
            : <span className="ok-text grow">✓ API key saved (encrypted){status.apiKeyCheck?.ok ? " and working" : ""}</span>}
            <button onClick={async () => { await api.forget(product, "apiKey"); refresh(); }}>Forget</button></div>
          {status.apiKeyCheck?.ok === false && status.apiKeyCheck.ip && (
            <IpApprovalPanel ip={status.apiKeyCheck.ip} retryLabel="I approved it, check again"
              onRetry={async () => { await api.status(product, true).catch(() => null); refresh(); }} />
          )}
          {status.apiKeyCheck?.ok === false && !status.apiKeyCheck.ip && <p className="error small">{status.apiKeyCheck.reason}</p>}
        </>
      ) : (
        <div className="row">
          <input className="grow" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="paste the API key" />
          <button className="primary" onClick={save} disabled={!key}>Save</button>
        </div>
      )}
      {blocked && !status?.apiKey && <>
        <p className="error">⚠ {displayName(product)} refused the key from this machine's address.</p>
        <IpApprovalPanel ip={blocked} retryLabel="I approved it, save again" onRetry={save} />
      </>}
      {msg && <p className="ok-text">{msg}</p>}
      {err && <p className="error">{err}</p>}
    </div>
  );
}

function SessionCard({ m, product, status, refresh }: { m: Extract<AuthMethod, { kind: "webSession" }>; product: string; status: Status | null; refresh: () => Promise<void> }) {
  const [loginId, setLoginId] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  return (
    <div className="card">
      <h3>Sign in <span className="tag private">to run private actions</span></h3>
      <p className="muted">The catalog already lists Brevo's private actions; Brevo's internal API accepts only a signed-in session (the API key is refused), so running one needs you to sign in once here.</p>
      <p className="muted">Login page: <code>{m.loginUrl}</code>{m.options.length ? <> · options: {m.options.join(", ")}</> : null}</p>
      <p className="muted">{m.guidance}</p>
      {status?.session.connected && !loginId ? (
        <div className="row">{(() => { const st = sessionState(status.session); return st.kind === "expired"
          ? <span className="error">⚠ {st.label}. {EXPIRED_SESSION_HELP}</span>
          : <span className={st.kind === "alive" ? "ok-text" : "muted"}>{st.kind === "alive" ? "✓ " : ""}{st.label} ({status.session.appOrigin})</span>; })()}<button onClick={async () => { await api.forget(product, "session"); refresh(); }}>Forget</button></div>
      ) : !loginId ? (
        <button className="primary" onClick={async () => { setErr(""); try { setLoginId((await api.loginStart(product, m.loginUrl)).loginId); } catch (e) { setErr((e as Error).message); } }}>Sign in</button>
      ) : (
        <div className="row">
          <span>Sign in in the {status?.viewerUrl ? "browser below" : "window that opened"}, wait for the dashboard, then:</span>
          <button className="primary" onClick={async () => { setErr(""); try { const r = await api.loginFinish(loginId); setMsg(`Saved session for ${r.appOrigin} (${r.cookieCount} cookies, encrypted).`); setLoginId(null); refresh(); } catch (e) { const m = (e as Error).message; setErr(m); if (!keepsLoginWindow(m)) setLoginId(null); } }}>I'm signed in</button>
        </div>
      )}
      {loginId && <Viewer url={status?.viewerUrl} label="Login browser (sign in here)" />}
      {msg && <p className="ok-text">{msg}</p>}
      {err && <p className="error">{err}</p>}
    </div>
  );
}
