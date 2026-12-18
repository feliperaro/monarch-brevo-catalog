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
