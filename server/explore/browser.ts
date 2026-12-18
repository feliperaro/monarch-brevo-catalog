import { chromium, type Browser, type BrowserContext, type Page, type Route } from "playwright";
import type { StorageState } from "../connect/session";
import { attachRecorder } from "../discovery/recorder";
import { DENY } from "../discovery/crawler";
import type { RawExchange } from "../discovery/normalize";
import { registrableDomain } from "../config";
import { checkTypedText, guardRequest, noteResponse, type GuardState } from "./guard";

export type SnapshotEl = { n: number; role: string; name: string; tag: string; type?: string; href?: string; placeholder?: string };
export type Snapshot = { url: string; title: string; elements: SnapshotEl[]; text: string; tabs: number };

const MAX_ELEMENTS = 150;
const MAX_TEXT = 3000;

/** Runs in the page: numbers the visible interactive elements (data-mc-n) and describes them. */
function describePage(max: number): { elements: Omit<SnapshotEl, "n">[]; text: string } {
  const sel = "a[href], button, input, select, textarea, [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=switch], [role=option], [role=combobox]";
  document.querySelectorAll("[data-mc-n]").forEach((e) => e.removeAttribute("data-mc-n"));
  const visible = (e: Element) => {
    const r = e.getBoundingClientRect();
    const st = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none" && !(e as HTMLInputElement).disabled;
  };
  const roleOf = (e: Element) => {
    const explicit = e.getAttribute("role");
    if (explicit) return explicit;
    const tag = e.tagName.toLowerCase();
    const type = (e.getAttribute("type") ?? "").toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") return type === "search" ? "searchbox" : ["checkbox", "radio"].includes(type) ? type : ["button", "submit"].includes(type) ? "button" : "textbox";
    return tag;
  };
  /** Covered by something else (a modal's backdrop): clicking it would hit the cover. Off-screen elements are kept (a click scrolls). */
  const covered = (e: Element) => {
    const r = e.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
    const hit = document.elementFromPoint(x, y);
    return !!hit && hit !== e && !e.contains(hit) && !hit.contains(e);
  };
  // An open dialog's elements come first, so a confirm modal at the end of a long page is never cut off.
  const dialogs = Array.from(document.querySelectorAll("[role=dialog], [role=alertdialog], [aria-modal=true], dialog[open]")).filter(visible);
  const all = Array.from(document.querySelectorAll(sel));
  const inDialog = (e: Element) => dialogs.some((d) => d.contains(e));
  const elements: Omit<SnapshotEl, "n">[] = [];
  for (const e of [...all.filter(inDialog), ...all.filter((x) => !inDialog(x))]) {
    if (elements.length >= max) break;
    if (!visible(e) || covered(e)) continue;
    const h = e as HTMLElement;
    const name = (e.getAttribute("aria-label") || h.innerText || e.getAttribute("placeholder") || e.getAttribute("title") || (e as HTMLInputElement).value || "").trim().replace(/\s+/g, " ").slice(0, 80);
    e.setAttribute("data-mc-n", String(elements.length + 1));
    elements.push({
      role: roleOf(e), name, tag: e.tagName.toLowerCase(),
      ...(e.getAttribute("type") ? { type: e.getAttribute("type")! } : {}),
      ...(e.getAttribute("href") ? { href: (e as HTMLAnchorElement).href } : {}),
      ...(e.getAttribute("placeholder") ? { placeholder: e.getAttribute("placeholder")! } : {}),
    });
  }
  return { elements, text: (document.body?.innerText ?? "").replace(/\n{3,}/g, "\n\n") };
}

/**
 * A signed-in browser the explorer drives. Every request passes the guard first (blocked ones are aborted and reported
 * on the next tool answer); every exchange is recorded for discovery.
 */
export class ExplorerBrowser {
  private last = new Map<number, SnapshotEl>();
  private pendingBlocked: string[] = [];
  /** A page load started to follow an allowed redirect. */
  private pendingNav: Promise<void> | null = null;

  private constructor(private browser: Browser, private context: BrowserContext, private guard: GuardState, private loginHosts: string[]) {}

  static async launch(opts: { startUrl: string; storageState: StorageState; headless: boolean; guard: GuardState; loginHosts: string[]; onExchange: (e: RawExchange) => void }): Promise<ExplorerBrowser> {
    const browser = await chromium.launch({ headless: opts.headless });
    try {
      // Service workers could send requests the route does not see.
      const context = await browser.newContext({ storageState: opts.storageState, viewport: { width: 1366, height: 900 }, serviceWorkers: "block" });
      const b = new ExplorerBrowser(browser, context, opts.guard, opts.loginHosts);
      await context.route("**/*", (route) => b.guardRoute(route));
      // WebSockets are not routed: nothing the app does over one could be checked, so none is opened.
      await context.routeWebSocket(/.*/, (ws) => { b.noteBlocked(`blocked: WebSocket ${ws.url().split("?")[0]} (not checkable)`); return ws.close(); });
      attachRecorder(context, (e) => {
        opts.onExchange(e);
        noteResponse({ method: e.method, url: e.url, body: e.requestBody }, e.status, e.responseBody, opts.guard);
      });
      const page = await context.newPage();
      await page.goto(opts.startUrl, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => undefined);
      await b.settle();
      return b;
    } catch (e) {
      await browser.close().catch(() => undefined);
      throw e;
    }
  }

  private noteBlocked(m: string): void {
    if (!this.pendingBlocked.includes(m)) this.pendingBlocked.push(m);
  }

  /**
   * Every request passes the guard; any error ends in an abort, never a crash. Page loads are fetched here without
   * following redirects, so each redirect target is checked too (the route sees only the first URL of a redirect chain).
   */
  private async guardRoute(route: Route): Promise<void> {
    const req = route.request();
    try {
      let navigation = false;
      try { navigation = req.isNavigationRequest() && req.frame().parentFrame() === null; } catch { /* service worker request */ }
      const r = { method: req.method(), url: req.url(), body: req.postData() ?? undefined, navigation };
      const d = guardRequest(r, this.guard);
      // A blocked page load is answered 204 No Content: the browser stays on the current page instead of an error page.
      const refuse = () => (navigation ? route.fulfill({ status: 204, body: "" }) : route.abort("blockedbyclient"));
      if (!d.allow) { this.noteBlocked(`blocked: ${d.reason} (${r.method} ${r.url.split("?")[0]})`); await refuse(); return; }
      if (!navigation) { await route.continue(); return; }
      const res = await route.fetch({ maxRedirects: 0 });
      const loc = res.headers()["location"];
      if (res.status() >= 300 && res.status() < 400 && loc) {
        // The browser would follow the rest of the chain unrouted. So the redirect ends here and the page loads its
        // target as a new navigation, which is routed and checked like any other (and so is each next hop).
        const next = new URL(loc, r.url).toString();
        if ((res.status() === 307 || res.status() === 308) && r.method !== "GET") {
          this.noteBlocked(`blocked: ${res.status()} redirect of a ${r.method} to ${next.split("?")[0]} (not checkable)`);
          await refuse(); return;
        }
        // route.fetch ran in this context, so cookies the redirect set are already in its jar.
        await route.fulfill({ status: 204, body: "" });
        const page = req.frame().page();
        this.pendingNav = page.goto(next, { waitUntil: "domcontentloaded", timeout: 30_000 }).then(() => undefined, () => undefined);
        return;
      }
      await route.fulfill({ response: res });
    } catch {
      await route.abort("failed").catch(() => undefined);
    }
  }

  /** The newest open tab: a click that opens a new tab moves the explorer there. */
  private get page(): Page {
    const open = this.context.pages().filter((p) => !p.isClosed());
    return open[open.length - 1];
  }

  private async settle(): Promise<void> {
    await new Promise((r) => setTimeout(r, 300)); // let a popup open
    while (this.pendingNav) { const p = this.pendingNav; this.pendingNav = null; await p; await new Promise((r) => setTimeout(r, 100)); }
    await this.page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
    await this.page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
  }

  private report(prefix: string): string {
    const lines = [prefix, ...this.pendingBlocked.splice(0)];
    return lines.join("\n");
  }

  async snapshot(): Promise<Snapshot> {
    const page = this.page;
    const d = await page.evaluate(describePage, MAX_ELEMENTS).catch(() => ({ elements: [], text: "" }));
    const elements = d.elements.map((e, i) => ({ n: i + 1, ...e }));
    this.last = new Map(elements.map((e) => [e.n, e]));
    return { url: page.url(), title: await page.title().catch(() => ""), elements, text: d.text.slice(0, MAX_TEXT), tabs: this.context.pages().length };
  }

  async screenshot(): Promise<Buffer> {
    return this.page.screenshot({ type: "jpeg", quality: 60 });
  }

  async inputValue(n: number): Promise<string> {
    return this.page.locator(`[data-mc-n="${n}"]`).inputValue().catch(() => "");
  }

  async click(n: number): Promise<string> {
    const target = this.page.locator(`[data-mc-n="${n}"]`);
    if ((await target.count()) === 0) return `element ${n} not found: take a new snapshot`;
    try { await target.first().click({ timeout: 5_000 }); } catch (e) { return this.report(`click on ${n} failed: ${(e as Error).message.split("\n")[0]}`); }
    await this.settle();
    return this.report(`now at ${this.page.url()}`);
  }

  async fill(n: number, text: string): Promise<string> {
    const el = this.last.get(n);
    if (!el) return `element ${n} not found: take a new snapshot`;
    const d = checkTypedText(text, el, this.guard);
    if (!d.allow) return `refused: ${d.reason}`;
    try { await this.page.locator(`[data-mc-n="${n}"]`).first().fill(text, { timeout: 5_000 }); } catch (e) { return this.report(`fill on ${n} failed: ${(e as Error).message.split("\n")[0]}`); }
    return this.report(`filled ${n}`);
  }

  async goto(url: string): Promise<string> {
    let u: URL;
    try { u = new URL(url, this.page.url()); } catch { return `refused: not a URL: ${url}`; }
    if (!/^https?:$/.test(u.protocol) || registrableDomain(u.toString()) !== this.guard.productDomain) return `refused: only pages of ${this.guard.productDomain}`;
    if (DENY.test(u.pathname + u.search)) return `refused: ${u.pathname} looks like sign-out, billing or a destructive page`;
    await this.page.goto(u.toString(), { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);
    await this.settle();
    return this.report(`now at ${this.page.url()}`);
  }

  /** The newest page is on a login host: the session ended. */
  sessionExpired(): boolean {
    try {
      const u = new URL(this.page.url());
      const at = `${u.host}${u.pathname}`;
      return this.loginHosts.some((h) => at.startsWith(h));
    } catch { return false; }
  }

  /** The session at the end, or undefined when the browser can no longer give it (crashed, closed). */
  async close(): Promise<StorageState | undefined> {
    const state = await this.context.storageState().catch(() => undefined);
    await this.browser.close().catch(() => undefined);
    return state;
  }
}
