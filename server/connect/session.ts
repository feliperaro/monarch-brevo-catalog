import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { createHash, randomUUID } from "node:crypto";
import type { Vault } from "../vault";

export type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

export const refs = {
  storageState: (p: string) => `${p}:storageState`,
  appOrigin: (p: string) => `${p}:appOrigin`,
  /** A secret body field of one captured endpoint (e.g. a CSRF token sent in JSON). */
  sessionBody: (p: string, captureKey: string, pointer: string) => `${p}:sessionBody:${createHash("sha1").update(`${captureKey} ${pointer}`).digest("hex").slice(0, 12)}`,
  apiKey: (p: string) => `${p}:apiKey`,
  sessionHeader: (p: string, name: string) => `${p}:sessionHeader:${name.toLowerCase()}`,
};

/** Builds the Cookie header a browser would send for this URL. */
export function cookieHeaderFor(ss: StorageState, url: string): string {
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  const now = Date.now() / 1000;
  return ss.cookies
    .filter((c) => {
      const d = c.domain.toLowerCase();
      const domainOk = d.startsWith(".") ? host === d.slice(1) || host.endsWith(d) : host === d;
      const p = c.path || "/";
      const pathOk = u.pathname === p || u.pathname.startsWith(p.endsWith("/") ? p : p + "/") || p === "/";
      const fresh = !(c.expires > 0 && c.expires < now);
      const secureOk = !c.secure || u.protocol === "https:";
      return domainOk && pathOk && fresh && secureOk;
    })
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
}

export function sessionStatus(product: string, vault: Vault): { connected: boolean; appOrigin?: string } {
  if (!vault.has(refs.storageState(product))) return { connected: false };
  const appOrigin = vault.get(refs.appOrigin(product));
  return { connected: true, ...(appOrigin ? { appOrigin } : {}) };
}

export function loadStorageState(product: string, vault: Vault): StorageState | undefined {
  const raw = vault.get(refs.storageState(product));
  return raw ? JSON.parse(raw) : undefined;
}

type Pending = { product: string; browser: Browser; context: BrowserContext; page: Page; loginHost: string };
const pending = new Map<string, Pending>();

/** Opens a visible browser on the login page. The user signs in themselves (handles 2FA, captchas, SSO). */
export async function startLogin(product: string, loginUrl: string): Promise<{ loginId: string }> {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  await page.goto(loginUrl, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => undefined);
  const loginId = randomUUID();
  pending.set(loginId, { product, browser, context, page, loginHost: new URL(loginUrl).hostname });
  browser.on("disconnected", () => pending.delete(loginId));
  return { loginId };
}

/** Saves the signed-in session (cookies + localStorage) into the vault and closes the window. */
export async function finishLogin(loginId: string, vault: Vault): Promise<{ appOrigin: string; cookieCount: number }> {
  const p = pending.get(loginId);
  if (!p) throw new Error("login window not found: it was closed or the server restarted. Start again.");
  // Use the most recently opened page that has left the login host (SSO flows can open popups).
  const pages = p.context.pages();
  const page = [...pages].reverse().find((x) => { try { return new URL(x.url()).hostname !== p.loginHost; } catch { return false; } }) ?? p.page;
  const appOrigin = new URL(page.url()).origin;
  const state = await p.context.storageState();
  await vault.set(refs.storageState(p.product), JSON.stringify(state));
  await vault.set(refs.appOrigin(p.product), appOrigin);
  pending.delete(loginId);
  await p.browser.close().catch(() => undefined);
  return { appOrigin, cookieCount: state.cookies.length };
}

export async function cancelLogin(loginId: string): Promise<void> {
  const p = pending.get(loginId);
  pending.delete(loginId);
  await p?.browser.close().catch(() => undefined);
}
