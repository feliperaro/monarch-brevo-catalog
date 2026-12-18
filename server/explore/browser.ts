import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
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
  const elements: Omit<SnapshotEl, "n">[] = [];
  for (const e of Array.from(document.querySelectorAll(sel))) {
    if (elements.length >= max) break;
    if (!visible(e)) continue;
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

  private constructor(private browser: Browser, private context: BrowserContext, private guard: GuardState, private loginHosts: string[]) {}

  static async launch(opts: { startUrl: string; storageState: StorageState; headless: boolean; guard: GuardState; loginHosts: string[]; onExchange: (e: RawExchange) => void }): Promise<ExplorerBrowser> {
    const browser = await chromium.launch({ headless: opts.headless });
    try {
      const context = await browser.newContext({ storageState: opts.storageState, viewport: { width: 1366, height: 900 } });
      const b = new ExplorerBrowser(browser, context, opts.guard, opts.loginHosts);
      await context.route("**/*", async (route) => {
        const req = route.request();
        const d = guardRequest({ method: req.method(), url: req.url(), body: req.postData() ?? undefined }, opts.guard);
        if (!d.allow) {
          b.pendingBlocked.push(`blocked: ${d.reason} (${req.method()} ${req.url().split("?")[0]})`);
          return route.abort("blockedbyclient").catch(() => undefined);
        }
        return route.continue().catch(() => undefined);
      });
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

  /** The newest open tab: a click that opens a new tab moves the explorer there. */
  private get page(): Page {
    const open = this.context.pages().filter((p) => !p.isClosed());
    return open[open.length - 1];
  }

  private async settle(): Promise<void> {
    await new Promise((r) => setTimeout(r, 300)); // let a popup open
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

  async close(): Promise<StorageState> {
    const state = await this.context.storageState().catch(() => ({ cookies: [], origins: [] }) as StorageState);
    await this.browser.close().catch(() => undefined);
    return state;
  }
}
