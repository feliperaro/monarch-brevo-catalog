import { test, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cookieHeaderFor, sessionStatus, type StorageState } from "../../server/connect/session";
import { Vault } from "../../server/vault";

const c = (name: string, value: string, domain: string, path: string, extra: Record<string, unknown> = {}) =>
  ({ name, value, domain, path, expires: -1, httpOnly: false, secure: true, sameSite: "Lax" as const, ...extra });

test("cookieHeaderFor matches domain, path and expiry", () => {
  const ss: StorageState = {
    cookies: [c("sid", "1", ".brevo.com", "/"), c("x", "2", "app.brevo.com", "/api"), c("old", "3", ".brevo.com", "/", { expires: 1 }), c("other", "4", "evil.com", "/"), c("host", "5", "brevo.com", "/")],
    origins: [],
  };
  expect(cookieHeaderFor(ss, "https://app.brevo.com/api/lists")).toBe("sid=1; x=2");
  expect(cookieHeaderFor(ss, "https://app.brevo.com/home")).toBe("sid=1");
  expect(cookieHeaderFor(ss, "https://brevo.com/")).toBe("sid=1; host=5");
});

test("cookieHeaderFor skips secure cookies on http and handles a path prefix boundary", () => {
  const ss: StorageState = { cookies: [c("s", "1", "localhost", "/"), c("p", "2", "localhost", "/api")], origins: [] };
  expect(cookieHeaderFor(ss, "http://localhost/apix")).toBe("");
  expect(cookieHeaderFor({ cookies: ss.cookies.map((x) => ({ ...x, secure: false })), origins: [] }, "http://localhost/api/x")).toBe("s=1; p=2");
});

test("sessionStatus reads the vault", async () => {
  const v = await Vault.open(join(mkdtempSync(join(tmpdir(), "s-")), "v.enc"), randomBytes(32));
  expect(sessionStatus("brevo", v)).toEqual({ connected: false });
  await v.set("brevo:storageState", JSON.stringify({ cookies: [], origins: [] }));
  await v.set("brevo:appOrigin", "https://app.brevo.com");
  expect(sessionStatus("brevo", v)).toEqual({ connected: true, appOrigin: "https://app.brevo.com" });
});

// A fake browser: enough of Playwright's Browser for startLogin, and it records close().
function fakeBrowser() {
  const handlers: (() => void)[] = [];
  const b = {
    closed: 0,
    on: (_ev: string, fn: () => void) => { handlers.push(fn); },
    close: async () => { b.closed++; handlers.forEach((f) => f()); },
    newContext: async () => ({ newPage: async () => ({ goto: async () => undefined }), pages: () => [] }),
  };
  return b;
}

test("startLogin closes an earlier pending login window of the same product, not of another", async () => {
  const { startLogin, cancelLogin } = await import("../../server/connect/session");
  const first = fakeBrowser(), other = fakeBrowser(), second = fakeBrowser();
  await startLogin("brevo", "https://login.brevo.com/", async () => first as any);
  const o = await startLogin("hubspot", "https://app.hubspot.com/login", async () => other as any);
  const s = await startLogin("brevo", "https://login.brevo.com/", async () => second as any);
  expect(first.closed).toBe(1);
  expect(other.closed).toBe(0);
  expect(second.closed).toBe(0);
  await cancelLogin(o.loginId); await cancelLogin(s.loginId);
});

test("pickAppPage does not take Brevo's new-device / 2FA step for a signed-in app page", async () => {
  const { pickAppPage } = await import("../../server/connect/session");
  const login = "https://login.brevo.com/";
  expect(pickAppPage(["https://app.brevo.com/2fa/login/new-device/40e3612bae"], login)).toBeUndefined();
  expect(pickAppPage(["https://app.brevo.com/verify-device"], login)).toBeUndefined();
  expect(pickAppPage(["https://app.brevo.com/2fa/login/new-device/40e3", "https://app.brevo.com/"], login)).toBe("https://app.brevo.com/");
});

test("finishLogin saves the browser identity with the session, and the next login window starts from the saved state", async () => {
  const { startLogin, finishLogin } = await import("../../server/connect/session");
  const v = await Vault.open(join(mkdtempSync(join(tmpdir(), "s-")), "v.enc"), randomBytes(32));
  const saved = { cookies: [c("did", "device-1", ".brevo.com", "/")], origins: [] };
  await v.set("brevo:storageState", JSON.stringify(saved));
  let ctxOpts: any;
  const page = { url: () => "https://app.brevo.com/", goto: async () => undefined, evaluate: async () => ({ userAgent: "Mozilla/5.0 test", platform: "Linux" }) };
  const browser = {
    on: () => undefined, close: async () => undefined,
    newContext: async (o: any) => { ctxOpts = o; return { newPage: async () => page, pages: () => [page], storageState: async () => ({ cookies: [c("auth", "new-auth-value-123", ".brevo.com", "/")], origins: [] }) }; },
  };
  const { loginId } = await startLogin("brevo", "https://login.brevo.com/", async () => browser as any, saved as any);
  expect(ctxOpts.storageState).toEqual(saved);
  await finishLogin(loginId, v);
  const stored = JSON.parse(v.get("brevo:storageState")!);
  expect(stored.identity).toEqual({ userAgent: "Mozilla/5.0 test", platform: "Linux" });
  expect(stored.cookies[0].value).toBe("new-auth-value-123");
});
