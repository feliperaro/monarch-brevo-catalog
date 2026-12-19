import { useCallback, useEffect, useState } from "react";
import { api, type AuthState, type PublicUser, type Status } from "./api";
import { tabsFor, type Tab } from "./nav";
import { Connect } from "./pages/Connect";
import { CatalogPage } from "./pages/Catalog";
import { Chat } from "./pages/Chat";
import { Dashboard } from "./pages/Dashboard";
import { Users } from "./pages/Users";
import { Login } from "./pages/Login";
import { AcceptInvite } from "./pages/AcceptInvite";
import { ChangePassword } from "./pages/ChangePassword";
import { sessionState } from "./sessionState";

const LABEL: Record<Tab, string> = { chat: "Chat", dashboard: "Dashboard", "admin:connect": "Connect", "admin:catalog": "Catalog", "admin:users": "Users" };

export function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [inviteToken, setInviteToken] = useState(() => (typeof location !== "undefined" && location.pathname === "/invite" ? location.hash.slice(1) : ""));

  const loadAuth = useCallback(async () => {
    try { setAuth(await api.authState()); } catch { setAuth({ setupNeeded: false, user: null }); }
  }, []);
  useEffect(() => { loadAuth(); }, [loadAuth]);
  // Any 401 (a restart ends every session) puts the login screen back.
  useEffect(() => {
    const onUnauth = () => setAuth((a) => ({ setupNeeded: a?.setupNeeded ?? false, user: null }));
    window.addEventListener("unauthenticated", onUnauth);
    return () => window.removeEventListener("unauthenticated", onUnauth);
  }, []);

  if (!auth) return <div className="auth-wrap"><p className="muted">Loading…</p></div>;
  const signedIn = (user: PublicUser) => { setInviteToken(""); setAuth({ setupNeeded: false, user }); };
  if (inviteToken && !auth.user) return <AcceptInvite token={inviteToken} onSignedIn={signedIn} />;
  if (!auth.user) return <Login setupNeeded={auth.setupNeeded} onSignedIn={signedIn} />;
  return <Shell user={auth.user} onSignedOut={() => setAuth({ setupNeeded: false, user: null })} />;
}

export function Shell({ user, onSignedOut }: { user: PublicUser; onSignedOut: () => void }) {
  const tabs = tabsFor(user.role);
  const isAdmin = user.role === "admin";
  const [tab, setTab] = useState<Tab>("chat");
  const [productUrl, setProductUrl] = useState(() => localStorage.getItem("productUrl") ?? "https://www.brevo.com");
  const [product, setProduct] = useState("");
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [pwOpen, setPwOpen] = useState(false);

  useEffect(() => { localStorage.setItem("productUrl", productUrl); }, [productUrl]);
  useEffect(() => {
    api.workspace().then((w) => {
      if (w.product) { setProduct(w.product); if (w.productUrl) setProductUrl(w.productUrl); }
    }).catch(() => {}).finally(() => setWorkspaceLoaded(true));
  }, []);
  const refresh = async () => { if (product) setStatus(await api.status(product).catch(() => null)); };
  useEffect(() => { refresh(); }, [product]);

  const signOut = async () => { await api.logout().catch(() => {}); onSignedOut(); };
  const tabButton = (t: Tab) => (
    <button key={t} className={tab === t ? "tab active" : "tab"} onClick={() => setTab(t)}>{LABEL[t]}</button>
  );
  const adminTabs = tabs.filter((t) => t.startsWith("admin:"));

  return (
    <div className="app">
      <header>
        <div className="brand">Agent Catalog</div>
        <nav>
          {tabs.filter((t) => !t.startsWith("admin:")).map(tabButton)}
          {adminTabs.length > 0 && <><span className="nav-sep muted small">Admin</span>{adminTabs.map(tabButton)}</>}
        </nav>
        {isAdmin && product && (
          <div className="pills">
            <span className={status?.apiKey ? "pill ok" : "pill"}>API key</span>
            <span className={sessionState(status?.session).pill} title={sessionState(status?.session).label}>Web session</span>
            <span className={status?.anthropic ? "pill ok" : "pill warn"}>Claude</span>
          </div>
        )}
        <div className="userbox">
          <button className="linklike" onClick={() => setPwOpen((o) => !o)}>{user.username} ({user.role})</button>
          <span className="muted">·</span>
          <button className="linklike" onClick={signOut}>Sign out</button>
        </div>
      </header>
      {pwOpen && <div className="pw-pop"><ChangePassword onClose={() => setPwOpen(false)} /></div>}
      <Pages role={user.role} tab={tab} product={product} productUrl={productUrl} setProductUrl={setProductUrl} setProduct={setProduct} status={status} refresh={refresh} workspaceLoaded={workspaceLoaded} />
    </div>
  );
}

type PagesProps = { role: PublicUser["role"]; tab: Tab; product: string; productUrl: string; setProductUrl: (u: string) => void; setProduct: (p: string) => void; status: Status | null; refresh: () => Promise<void>; workspaceLoaded: boolean };

/** Every page stays mounted (hidden when inactive): a running recording keeps its Stop button, a chat keeps its transcript. */
export function Pages({ role, tab, product, productUrl, setProductUrl, setProduct, status, refresh, workspaceLoaded }: PagesProps) {
  const isAdmin = role === "admin";
  return (
    <main>
      <div hidden={tab !== "chat"}>{product ? <Chat key={product} product={product} status={status} /> : workspaceLoaded && <p className="note">An admin needs to connect a product first.</p>}</div>
      <div hidden={tab !== "dashboard"}><Dashboard role={role} product={product} active={tab === "dashboard"} /></div>
      {isAdmin && <div hidden={tab !== "admin:connect"}><Connect productUrl={productUrl} setProductUrl={setProductUrl} product={product} setProduct={setProduct} status={status} refresh={refresh} /></div>}
      {isAdmin && product && <div hidden={tab !== "admin:catalog"}><CatalogPage key={product} product={product} productUrl={productUrl} status={status} active={tab === "admin:catalog"} /></div>}
      {isAdmin && <div hidden={tab !== "admin:users"}><Users /></div>}
    </main>
  );
}
