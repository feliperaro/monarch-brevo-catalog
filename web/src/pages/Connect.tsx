import { useEffect, useState, type ReactNode } from "react";
import { api, blockedIpOf, type AuthMethod, type Connection, type Status } from "../api";
import { connectionSummary, displayName } from "../connections";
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
      setInfo(detectedLine(r));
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
      {none && <Intro />}
      <div className="row connections-head">
        <h3 className="grow">Connections</h3>
        {!none && !adding && <button onClick={() => setAdding(true)}>+ Add a product</button>}
      </div>
      {connections && connections.length > 0 && (
        <ConnectionList connections={connections} onSelect={select}>
          {info && <p className="note">{info}</p>}
          {product && shown.length > 0 && (
            <div className="cards">
              {shown.map((m) => m.kind === "apiKey" ? <ApiKeyCard key={m.kind} m={m} product={product} status={status} refresh={refresh} />
                : m.kind === "webSession" ? <SessionCard key={m.kind} m={m} product={product} status={status} refresh={refresh} /> : null)}
            </div>
          )}
        </ConnectionList>
      )}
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
    </section>
  );
}

/** What Detect read, in discovery's own words: the specs' documented operations, not the catalog's total. */
export function detectedLine(r: { specUrls: string[]; publicActions: number }): string {
  if (!r.publicActions) return "No public API spec found.";
  const n = r.specUrls.length;
  return `Found ${n} OpenAPI spec${n === 1 ? "" : "s"} with ${r.publicActions} documented operations.`;
}

/** The first screen's one line: what the three steps are. */
export function Intro() {
  return <p className="note">Connect a product, explore what it can do, then ask the agent to do it.</p>;
}

const MARK = { done: "✓", attention: "⚠", todo: "·" } as const;

/** One row per product Detect has seen; the current one is the product steps 2 and 3 work on, and holds its ways to connect. */
export function ConnectionList({ connections, onSelect, children }: { connections: Connection[]; onSelect: (c: Connection) => void; children?: ReactNode }) {
  return (
    <ul className="connections">
      {connections.map((c) => {
        const d = connectionSummary(c.status);
        const n = c.catalog.public + c.catalog.private + c.catalog.both;
        return (
          <li key={c.product} className={`connection-item ${c.current ? "current" : ""}`}>
            <button className={`connection ${c.current ? "current" : ""}`} aria-current={c.current ? "true" : undefined} aria-expanded={c.current} onClick={() => !c.current && onSelect(c)}>
              <span className="conn-name">{displayName(c.product)}</span>
              <span className="muted small mono">{c.productUrl.replace(/^https?:\/\//, "")}</span>
              <span className={`door ${d.public.mark}`}><span className="tag">public</span> {MARK[d.public.mark]} {d.public.text}</span>
              <span className={`door ${d.private.mark}`}><span className="tag private">private</span> {MARK[d.private.mark]} {d.private.text}</span>
              <span className="muted small">{n} actions</span>
              <span className="conn-state small">{c.current ? "selected" : "select →"}</span>
            </button>
            {c.current && <div className="connection-body">{children}</div>}
          </li>
        );
      })}
    </ul>
  );
}

/** Brevo blocks API calls from addresses not on the account's list: name this one and let the user retry once approved. */
export function IpApprovalPanel({ ip, retryLabel, onRetry, busy = false, disabled = false, again = false }:
  { ip: string; retryLabel: string; onRetry: () => void; busy?: boolean; disabled?: boolean; again?: boolean }) {
  return (
    <div className="note">
      Approve this IP in Brevo: <code>{ip}</code>
      <div className="row"><a className="button primary" href="https://app.brevo.com/security/authorised_ips" target="_blank" rel="noreferrer">Open Authorised IPs ↗</a>
        <button onClick={onRetry} disabled={busy || disabled}>{busy ? "Checking…" : retryLabel}</button></div>
      {again && <p className="error small">Still blocked. Brevo can take a minute to apply an approval; try again shortly.</p>}
      <p className="muted small">Brevo checks the IP of every API call. Home connections change IPv6 addresses often; you can also turn IP blocking off on that page.</p>
    </div>
  );
}

export function ApiKeyCard({ m, product, status, refresh }: { m: Extract<AuthMethod, { kind: "apiKey" }>; product: string; status: Status | null; refresh: () => Promise<void> }) {
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [blocked, setBlocked] = useState<string | null>(null);
  const [again, setAgain] = useState(false);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (saving || !key) return; // one save at a time; the server probes Brevo several times
    setErr(""); setMsg(""); setSaving(true);
    try {
      const r = await api.saveApiKey(product, key);
      setKey(""); setBlocked(null); setAgain(false);
      setMsg(r.validatedWith ? `Saved and checked with “${r.validatedWith}”.${r.note ? " " + r.note : ""}` : r.note ?? "Saved.");
      await refresh();
    } catch (e) {
      const ip = blockedIpOf(e);
      setAgain(!!ip && blocked !== null);
      if (ip) setBlocked(ip); else { setBlocked(null); setErr((e as Error).message); }
    } finally { setSaving(false); }
  };
  const [checking, setChecking] = useState(false);
  const recheck = async () => {
    if (checking) return;
    setChecking(true);
    try { await api.status(product, true).catch(() => null); await refresh(); } finally { setChecking(false); }
  };
  return (
    <div className="card">
      <h3>API key <span className="tag">public actions</span></h3>
      <p className="muted">{product === "brevo" ? "Brevo: Settings → SMTP & API → API Keys → Generate a new API key." : "Create one in the product's API settings."} Stored encrypted on this machine, never shown again.</p>
      {status?.apiKey ? (
        <>
          <div className="row">{status.apiKeyCheck?.ok === false
            ? <span className="error grow">⚠ Brevo refused the saved key{status.apiKeyCheck.ip ? " from this machine" : ""}.</span>
            : <span className="ok-text grow">✓ API key saved (encrypted){status.apiKeyCheck?.ok ? " and working" : ""}</span>}
            <button onClick={async () => { await api.forget(product, "apiKey"); refresh(); }}>Forget</button></div>
          {status.apiKeyCheck?.ok === false && status.apiKeyCheck.ip && (
            <IpApprovalPanel ip={status.apiKeyCheck.ip} retryLabel="I approved it, check again" onRetry={recheck} busy={checking} />
          )}
          {status.apiKeyCheck?.ok === false && !status.apiKeyCheck.ip && <p className="error small">{status.apiKeyCheck.reason}</p>}
        </>
      ) : (
        <div className="row">
          <input className="grow" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="paste the API key" />
          <button className="primary" onClick={save} disabled={!key || saving}>{saving ? "Checking…" : "Save"}</button>
        </div>
      )}
      {blocked && !status?.apiKey && <>
        <p className="error">⚠ {displayName(product)} refused the key from this machine's address.</p>
        <IpApprovalPanel ip={blocked} retryLabel="I approved it, save again" onRetry={save} busy={saving} disabled={!key} again={again} />
      </>}
      {msg && <p className="ok-text">{msg}</p>}
      {err && <p className="error">{err}</p>}
    </div>
  );
}

/** The login page's host, or the URL as given when it does not parse. */
const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };

export function SessionCard({ m, product, status, refresh }: { m: Extract<AuthMethod, { kind: "webSession" }>; product: string; status: Status | null; refresh: () => Promise<void> }) {
  const [loginId, setLoginId] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const where = status?.viewerUrl ? "in the browser below" : "in its own window";
  return (
    <div className="card">
      <h3>Sign in <span className="tag private">to run private actions</span></h3>
      <p className="muted">Opens {hostOf(m.loginUrl)}{m.options.length ? ` (${m.options.join(", ")})` : ""} {where}. You sign in; the session is stored encrypted.</p>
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
