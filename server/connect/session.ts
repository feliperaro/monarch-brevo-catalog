import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { createHash, randomUUID } from "node:crypto";
import type { Vault } from "../vault";
import { registrableDomain } from "../config";

export type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>> & {
  /** The signed-in browser's identity. Brevo revokes a session whose cookie arrives with another one (measured 2026-12-19). */
  identity?: { userAgent: string; platform?: string };
};

/** A sign-in step that is not the signed-in app yet: 2FA, a new-device check, a verification page. */
const NOT_SIGNED_IN_YET = /\/(2fa|mfa|new-device|verify|verification|two-factor)(\/|-|$)/i;

const h12 = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);

export const refs = {
  storageState: (p: string) => `${p}:storageState`,
  appOrigin: (p: string) => `${p}:appOrigin`,
  apiKey: (p: string) => `${p}:apiKey`,
  /** A secret header of one captured endpoint (two backends can send different tokens under the same header name). */
  sessionHeader: (p: string, captureKey: string, name: string) => `${p}:sessionHeader:${name.toLowerCase()}:${h12(captureKey)}`,
  /** A secret body field of one captured endpoint (e.g. a CSRF token sent in JSON). */
  sessionBody: (p: string, captureKey: string, pointer: string) => `${p}:sessionBody:${h12(`${captureKey} ${pointer}`)}`,
  /** A session value in one captured endpoint's path or query. */
  sessionUrl: (p: string, captureKey: string, where: string) => `${p}:sessionUrl:${h12(`${captureKey} ${where}`)}`,
  /** Prefix of every entry above: all of them come from the web session and go when it is forgotten. */
  sessionPrefix: (p: string) => `${p}:session`,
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

/** Writes a browser's state over the saved one, keeping the identity finishLogin read: a raw Playwright state has none. */
export async function saveStorageState(product: string, vault: Vault, state: StorageState, previous?: StorageState): Promise<void> {
  const identity = state.identity ?? previous?.identity;
  await vault.set(refs.storageState(product), JSON.stringify({ ...state, ...(identity ? { identity } : {}) }));
}

type Pending = { product: string; browser: Browser; context: BrowserContext; page: Page; loginHost: string; loginUrl: string };
const pending = new Map<string, Pending>();

/** Opens a visible browser on the login page. The user signs in themselves (handles 2FA, captchas, SSO). */
export async function startLogin(product: string, loginUrl: string, launch: () => Promise<Browser> = () => chromium.launch({ headless: false }), previous?: StorageState): Promise<{ loginId: string }> {
  // Check the URL before a window opens: a window opened for a bad URL would be left with nothing to close it.
  let url: URL;
  try { url = new URL(loginUrl); } catch { throw new Error(`Not a valid login URL: "${loginUrl}". Use a full address such as https://login.example.com/`); }
  if (!/^https?:$/.test(url.protocol)) throw new Error(`Not a valid login URL: "${loginUrl}" (needs http or https).`);
  // One login window per product: an earlier one left open keeps a second live session that can revoke the saved one.
  for (const [id, p] of [...pending]) if (p.product === product) await cancelLogin(id);
  const browser = await launch();
  try {
    // Starting from the last saved state keeps the product's device cookie, so it may skip its new-device check.
    const { identity: _identity, ...prevState } = previous ?? ({} as StorageState);
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, ...(previous ? { storageState: prevState as StorageState } : {}) });
    const page = await context.newPage();
    await page.goto(url.toString(), { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => undefined);
    const loginId = randomUUID();
    pending.set(loginId, { product, browser, context, page, loginHost: url.hostname, loginUrl: url.toString() });
    browser.on("disconnected", () => pending.delete(loginId));
    return { loginId };
  } catch (e) {
    await browser.close().catch(() => undefined);
    throw e;
  }
}

/**
 * The app page to take the session origin from: the most recent http(s) page on the product's domain that has left the
 * login host. Blank tabs, browser error pages and SSO popups (accounts.google.com…) never count.
 */
export function pickAppPage(urls: string[], loginUrl: string): string | undefined {
  const login = new URL(loginUrl);
  const domain = registrableDomain(login.toString());
  return [...urls].reverse().find((u) => {
    try {
      const x = new URL(u);
      return /^https?:$/.test(x.protocol) && x.hostname !== login.hostname && registrableDomain(x.toString()) === domain && !NOT_SIGNED_IN_YET.test(x.pathname);
    } catch { return false; }
  });
}

/** Saves the signed-in session (cookies + localStorage) into the vault and closes the window. */
export async function finishLogin(loginId: string, vault: Vault): Promise<{ appOrigin: string; cookieCount: number }> {
  const p = pending.get(loginId);
  if (!p) throw new Error("login window not found: it was closed or the server restarted. Start again.");
  // The product's own app page, not a blank tab or an SSO popup that is still open.
  const appUrl = pickAppPage(p.context.pages().map((x) => x.url()), p.loginUrl);
  if (!appUrl) throw new Error(`The login window is not on ${registrableDomain(p.loginUrl)}'s app yet. Finish signing in, including any 2FA or new-device check (a code by email), until the dashboard shows, then click "I'm signed in" again.`);
  const appOrigin = new URL(appUrl).origin;
  const appPage = p.context.pages().find((x) => x.url() === appUrl);
  const identity = await appPage?.evaluate(() => ({ userAgent: navigator.userAgent, platform: (navigator as any).userAgentData?.platform as string | undefined })).catch(() => undefined);
  const state: StorageState = { ...(await p.context.storageState()), ...(identity?.userAgent ? { identity } : {}) };
  await saveStorageState(p.product, vault, state);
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
