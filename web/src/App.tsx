import { useEffect, useState } from "react";
import { api, type Status } from "./api";
import { Connect } from "./pages/Connect";
import { CatalogPage } from "./pages/Catalog";
import { Chat } from "./pages/Chat";

type Tab = "connect" | "catalog" | "chat";

export function App() {
  const [tab, setTab] = useState<Tab>("connect");
  const [productUrl, setProductUrl] = useState(() => localStorage.getItem("productUrl") ?? "https://www.brevo.com");
  const [product, setProduct] = useState(() => localStorage.getItem("product") ?? "");
  const [status, setStatus] = useState<Status | null>(null);

  const refresh = async () => { if (product) setStatus(await api.status(product).catch(() => null)); };
  useEffect(() => { localStorage.setItem("productUrl", productUrl); }, [productUrl]);
  useEffect(() => { localStorage.setItem("product", product); refresh(); }, [product]);

  return (
    <div className="app">
      <header>
        <div className="brand">Agent Catalog <span className="muted">· discover what a product can do, then let an agent do it</span></div>
        <nav>
          {(["connect", "catalog", "chat"] as Tab[]).map((t, i) => (
            <button key={t} className={tab === t ? "tab active" : "tab"} onClick={() => setTab(t)} disabled={t !== "connect" && !product}>
              {i + 1}. {t === "connect" ? "Connect" : t === "catalog" ? "Catalog" : "Chat"}
            </button>
          ))}
        </nav>
        {product && (
          <div className="pills">
            <span className={status?.apiKey ? "pill ok" : "pill"}>API key</span>
            <span className={status?.session.connected ? "pill ok" : "pill"}>Web session</span>
            <span className={status?.anthropic ? "pill ok" : "pill warn"}>Claude</span>
          </div>
        )}
      </header>
      {/* Every page stays mounted (hidden when inactive): a running recording keeps its Stop button, a chat keeps its transcript. */}
      <main>
        <div hidden={tab !== "connect"}><Connect productUrl={productUrl} setProductUrl={setProductUrl} product={product} setProduct={setProduct} status={status} refresh={refresh} /></div>
        {product && <div hidden={tab !== "catalog"}><CatalogPage key={product} product={product} productUrl={productUrl} status={status} active={tab === "catalog"} /></div>}
        {product && <div hidden={tab !== "chat"}><Chat key={product} product={product} status={status} /></div>}
      </main>
    </div>
  );
}
