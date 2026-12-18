import { chromium, type Page } from "playwright";
import type { StorageState } from "../connect/session";
import { attachRecorder } from "./recorder";
import type { RawExchange } from "./normalize";

/** Links a read-only crawler must never follow. */
export const DENY = /logout|log-out|signout|sign-out|disconnect|delete|remove|unsubscribe|cancel|deactivate|billing|upgrade|checkout|payment|invoice/i;

export async function linksOn(page: Page, origin: string): Promise<string[]> {
  let hrefs: string[];
  try {
    hrefs = await page.$$eval("a[href], [data-href], [routerlink]", (els) =>
      els.map((e) => e.getAttribute("href") ?? e.getAttribute("data-href") ?? e.getAttribute("routerlink") ?? ""));
  } catch {
    return []; // the page navigated away while we read it (SPA redirect): skip its links, keep crawling
  }
  const out: string[] = [];
  for (const h of hrefs) {
    if (!h || h.startsWith("javascript:") || h.startsWith("mailto:") || h.startsWith("tel:")) continue;
    try {
      const u = new URL(h, page.url());
      u.hash = "";
      if (u.origin === origin && !DENY.test(u.pathname + u.search)) out.push(u.toString());
    } catch { /* ignore */ }
  }
  return out;
}

/**
 * Read-only breadth-first crawl of the signed-in app: navigates only, never clicks buttons or submits forms.
 * Returns the browser's session at the end (cookies the app rotated during the crawl, such as a CSRF token).
 */
export async function crawl(opts: {
  startUrl: string; storageState: StorageState; maxPages: number; headless: boolean;
  onPage: (url: string, n: number) => void; onExchange: (e: RawExchange) => void; signal?: AbortSignal;
}): Promise<StorageState | undefined> {
  if (opts.signal?.aborted) return undefined;
  const browser = await chromium.launch({ headless: opts.headless });
  try {
    const context = await browser.newContext({ storageState: opts.storageState, viewport: { width: 1366, height: 900 } });
    const detach = attachRecorder(context, opts.onExchange);
    const page = await context.newPage();
    const origin = new URL(opts.startUrl).origin;
    const queue = [new URL(opts.startUrl).toString()];
    const seen = new Set(queue);
    let n = 0;
    while (queue.length && n < opts.maxPages && !opts.signal?.aborted) {
      const url = queue.shift()!;
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
      } catch { continue; }
      // SPA redirects (e.g. to a login page or another origin) are not part of this crawl.
      if (new URL(page.url()).origin !== origin) continue;
      n++;
      opts.onPage(url, n);
      for (const l of await linksOn(page, origin)) {
        const key = l.replace(/\/$/, "");
        if (!seen.has(l) && !seen.has(key)) { seen.add(l); seen.add(key); queue.push(l); }
      }
    }
    await page.waitForTimeout(500);
    detach();
    return await context.storageState().catch(() => undefined);
  } finally {
    await browser.close();
  }
}

/** Opens a visible, signed-in browser; everything the user does is recorded until stop(). stop() returns the refreshed session. */
export async function startGuidedRecording(opts: { startUrl: string; storageState: StorageState; onExchange: (e: RawExchange) => void }): Promise<{ stop: () => Promise<StorageState> }> {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ storageState: opts.storageState, viewport: { width: 1366, height: 900 } });
  const detach = attachRecorder(context, opts.onExchange);
  const page = await context.newPage();
  await page.goto(opts.startUrl, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => undefined);
  return {
    stop: async () => {
      await new Promise((r) => setTimeout(r, 800)); // let in-flight responses finish
      detach();
      const state = await context.storageState().catch(() => opts.storageState);
      await browser.close().catch(() => undefined);
      return state;
    },
  };
}
