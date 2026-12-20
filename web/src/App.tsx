import { useEffect, useState } from "react";
import { api, type Dashboard, type Status } from "./api";
import { STEPS, type StepId } from "./nav";
import { firstOpenStep, stepState } from "./steps";
import { ThemeToggle, useTheme } from "./theme";
import { Connect } from "./pages/Connect";
import { CatalogPage } from "./pages/Catalog";
import { Chat } from "./pages/Chat";
import { RecentActions } from "./pages/RecentActions";

const MARK = { done: "✓", attention: "⚠", todo: "·" } as const;

/** The one warning when the server has no model: shown above every step, so the chat page adds none of its own. */
export function ModelBanner({ status }: { status: Status | null }) {
  if (!status || status.anthropic) return null;
  return <p className="banner warn">The model is not configured on the server: set <code>ANTHROPIC_API_KEY</code> in <code>.env</code> (or run <code>ant auth login</code>), then restart.</p>;
}

/** Open a step from the top: a step or "Next" button clicked low on a long page must not leave the new title cut off. */
export function goToStep(id: StepId, setTab: (id: StepId) => void, scrollTop: () => void = () => window.scrollTo({ top: 0 })) {
  setTab(id);
  scrollTop();
}

/** The brief's three parts are the whole app: no app sign-in, it runs on the reviewer's own machine. */
export function App() {
  const [tab, setTab] = useState<StepId | null>(null);
  const [productUrl, setProductUrl] = useState(() => localStorage.getItem("productUrl") ?? "https://www.brevo.com");
  const [product, setProduct] = useState("");
  const [workspaceLoaded, setWorkspaceLoaded] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [dash, setDash] = useState<Dashboard | null>(null);

  useEffect(() => { localStorage.setItem("productUrl", productUrl); }, [productUrl]);
  useEffect(() => {
    api.workspace().then((w) => {
      if (w.product) { setProduct(w.product); if (w.productUrl) setProductUrl(w.productUrl); }
    }).catch(() => {}).finally(() => setWorkspaceLoaded(true));
  }, []);
  const refresh = async () => {
    const [s, d] = await Promise.all([product ? api.status(product).catch(() => null) : Promise.resolve(null), api.dashboard().catch(() => null)]);
    setStatus(s); setDash(d);
  };
  useEffect(() => { if (workspaceLoaded) refresh(); }, [product, workspaceLoaded, tab]);

  const [theme, toggleTheme] = useTheme();
  const steps = stepState(status, dash?.catalog ?? null, dash?.activity ?? null, dash?.discovered ?? false);
  // Open on the first step that is not done, once what the server knows has loaded.
  useEffect(() => { if (tab === null && workspaceLoaded && (dash || !product)) setTab(firstOpenStep(steps)); }, [workspaceLoaded, dash, product]);
  const current = tab ?? "connect";
  const go = (id: StepId) => goToStep(id, setTab);

  return (
    <div className="app">
      <header>
        <ThemeToggle theme={theme} onToggle={toggleTheme} />
        <nav className="steps">
          {STEPS.map((s) => (
            <button key={s.id} className={`step ${current === s.id ? "active" : ""} ${steps[s.id].state}`} onClick={() => go(s.id)}>
              <span className="mark">{MARK[steps[s.id].state]}</span> {s.label}
            </button>
          ))}
        </nav>
      </header>
      <ModelBanner status={status} />
      <Pages tab={current} go={go} product={product} productUrl={productUrl} setProductUrl={setProductUrl} setProduct={setProduct} status={status} refresh={refresh} workspaceLoaded={workspaceLoaded} />
    </div>
  );
}

type PagesProps = {
  tab: StepId; go: (t: StepId) => void; product: string; productUrl: string; setProductUrl: (u: string) => void; setProduct: (p: string) => void;
  status: Status | null; refresh: () => Promise<void>; workspaceLoaded: boolean;
};

/** Every step stays mounted (hidden when inactive): a running recording keeps its Stop button, a chat keeps its transcript. */
export function Pages({ tab, go, product, productUrl, setProductUrl, setProduct, status, refresh, workspaceLoaded }: PagesProps) {
  const [turns, setTurns] = useState(0);
  const needProduct = workspaceLoaded && !product && <p className="note">Connect a product first (step 1).</p>;
  return (
    <main>
      <div hidden={tab !== "connect"}>
        <Connect productUrl={productUrl} setProductUrl={setProductUrl} product={product} setProduct={setProduct} status={status} refresh={refresh} />
        {product && <div className="next"><button className="primary" onClick={() => go("discover")}>Next: Explore the catalog →</button></div>}
      </div>
      <div hidden={tab !== "discover"}>
        {product ? <>
          <CatalogPage key={product} product={product} productUrl={productUrl} status={status} active={tab === "discover"} refresh={refresh} />
          <div className="next"><button className="primary" onClick={() => go("run")}>Next: Ask the agent →</button></div>
        </> : needProduct}
      </div>
      <div hidden={tab !== "run"}>
        {product ? (
          <div className="run-layout">
            <Chat key={product} product={product} status={status} onTurnEnd={() => { setTurns((n) => n + 1); refresh(); }} />
            <RecentActions product={product} refreshKey={turns} />
          </div>
        ) : needProduct}
      </div>
    </main>
  );
}
