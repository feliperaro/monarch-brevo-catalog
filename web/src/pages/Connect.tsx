import { useEffect, useState } from "react";
import { api, type AuthMethod, type Status } from "../api";
import { Viewer } from "../Viewer";
import { sessionState } from "../sessionState";
import { shownMethods } from "../connectMethods";

type Props = { productUrl: string; setProductUrl: (u: string) => void; product: string; setProduct: (p: string) => void; status: Status | null; refresh: () => Promise<void> };

export function Connect({ productUrl, setProductUrl, product, setProduct, status, refresh }: Props) {
  const [methods, setMethods] = useState<AuthMethod[] | null>(null);
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [elapsed, setElapsed] = useState(0);
  // After a reload, rebuild the cards from what the last Detect found instead of showing an empty page.
  useEffect(() => {
    api.workspace().then((w) => { if (w.product && w.methods) setMethods((m) => m ?? w.methods!); }).catch(() => {});
  }, []);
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
      setInfo(r.publicActions ? `Found ${r.specUrls.length} OpenAPI spec(s): ${r.publicActions} public actions added to the catalog.` : "No public API spec found.");
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <section>
      <h2>Connect an account</h2>
      <p className="muted">Enter the product's URL. The app looks for its public API spec and login page, then shows you each way to connect your own account.</p>
      <div className="row">
        <input className="grow" value={productUrl} onChange={(e) => setProductUrl(e.target.value)} placeholder="https://www.brevo.com" onKeyDown={(e) => e.key === "Enter" && detect()} />
        <button className="primary" onClick={detect} disabled={busy}>{busy ? "Detecting…" : "Detect auth methods"}</button>
      </div>
      {busy && <p className="muted">Looking for API specs and the login page… {elapsed}s</p>}
      {err && <p className="error">{err}</p>}
      {info && <p className="note">{info}</p>}
      <div className="cards">
        {shownMethods(methods).map((m, i) => m.kind === "apiKey" ? <ApiKeyCard key={i} m={m} product={product} status={status} refresh={refresh} />
          : m.kind === "webSession" ? <SessionCard key={i} m={m} product={product} status={status} refresh={refresh} /> : null)}
      </div>
    </section>
  );
}

function ApiKeyCard({ m, product, status, refresh }: { m: Extract<AuthMethod, { kind: "apiKey" }>; product: string; status: Status | null; refresh: () => Promise<void> }) {
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const save = async () => {
    setErr(""); setMsg("");
    try {
      const r = await api.saveApiKey(product, key);
      setKey("");
      setMsg(r.validatedWith ? `Saved and checked with “${r.validatedWith}”.${r.note ? " " + r.note : ""}` : r.note ?? "Saved.");
      await refresh();
    } catch (e) { setErr((e as Error).message); }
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
            <div className="note">
              Approve this IP in Brevo: <code>{status.apiKeyCheck.ip}</code>
              <div className="row"><a className="button primary" href="https://app.brevo.com/security/authorised_ips" target="_blank" rel="noreferrer">Open Authorised IPs ↗</a>
                <button onClick={async () => { await api.status(product, true).catch(() => null); refresh(); }}>I approved it, check again</button></div>
              <p className="muted small">Brevo checks the IP of every API call. Home connections change IPv6 addresses often; you can also turn IP blocking off on that page.</p>
            </div>
          )}
          {status.apiKeyCheck?.ok === false && !status.apiKeyCheck.ip && <p className="error small">{status.apiKeyCheck.reason}</p>}
        </>
      ) : (
        <div className="row">
          <input className="grow" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="paste the API key" />
          <button className="primary" onClick={save} disabled={!key}>Save</button>
        </div>
      )}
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
          ? <span className="error">⚠ {st.label}. Brevo rejected the saved session. Close Brevo in your other browser tabs, click Forget, then sign in here again.</span>
          : <span className={st.kind === "alive" ? "ok-text" : "muted"}>{st.kind === "alive" ? "✓ " : ""}{st.label} ({status.session.appOrigin})</span>; })()}<button onClick={async () => { await api.forget(product, "session"); refresh(); }}>Forget</button></div>
      ) : !loginId ? (
        <button className="primary" onClick={async () => { setErr(""); try { setLoginId((await api.loginStart(product, m.loginUrl)).loginId); } catch (e) { setErr((e as Error).message); } }}>Sign in</button>
      ) : (
        <div className="row">
          <span>Sign in in the {status?.viewerUrl ? "browser below" : "window that opened"}, wait for the dashboard, then:</span>
          <button className="primary" onClick={async () => { try { const r = await api.loginFinish(loginId); setMsg(`Saved session for ${r.appOrigin} (${r.cookieCount} cookies, encrypted).`); setLoginId(null); refresh(); } catch (e) { setErr((e as Error).message); setLoginId(null); } }}>I'm signed in</button>
        </div>
      )}
      {loginId && <Viewer url={status?.viewerUrl} label="Login browser (sign in here)" />}
      {msg && <p className="ok-text">{msg}</p>}
      {err && <p className="error">{err}</p>}
    </div>
  );
}
